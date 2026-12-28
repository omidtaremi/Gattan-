/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import React, { Suspense, useState, useEffect, useRef } from 'react';
import { AppDatabase, User, Period } from './types';
import {
  loadDatabase,
  loadDatabaseAsync,
  saveDatabase,
  saveDatabaseWithSyncMetaNow,
  getInitialDatabase,
  syncWithGoogleSheets,
  loadDatabaseFromSqlServer,
  saveDatabaseToSqlServer,
  sanitizeAndMergeDatabase,
  sanitizeAndMergeDatabaseWithMeta,
  sanitizeChangedCollections,
  getActiveBranchId,
  setActiveBranchId,
  getSavedPeriodIdForBranch,
  setSavedPeriodIdForBranch,
  getLocalBranches,
  createBlankBranchDatabase,
  flushBrowserDatabaseSaveNow,
} from './db';
import { createBlankPeriod, purgePeriodData, getPeriodRecordCounts } from './utils/periodIsolation';
import {
  executeFullPeriodCopy,
  getPeriodRecordSummary,
  type FullPeriodCopyScope,
} from './utils/periodCopyEngine';
import { ToastProvider, useErpFeedback } from './components/ui/ToastContext';
import { RbacModuleProvider } from './components/ui/UnifiedErpUi';
import { PWAInstallButton, PWAMobileInstallBanner, PWAUpdateToast } from './components/ui/PWAInstallButton';
import { useOnlineStatus } from './hooks/usePWAInstall';
import { ROUTE_SEO_DEFAULTS, applyPageSeo } from './utils/seo';
import CopyFromBranchModal from './components/ui/CopyFromBranchModal';
import LoginScreen, {
  type LoginDatabaseLoadingState,
  type LoginDatabaseLoadingStep,
} from './components/LoginScreen';
import { GattanBrandMark } from './components/GattanBrandMark';
import { testSqlServerConnection, pushToSqlServer, pullFromSqlServer, downloadSqlServerDDLScript } from './services/sqlServerService';
import { purgeServerPeriodDataApi } from './services/erpSuiteService';

import { lazyWithRetry } from './utils/lazyWithRetry';

// Lazy-load heavy ERP tab modules on demand with automatic retry on transient chunk/module fetch errors
const ItemManagement = lazyWithRetry(() => import('./components/ItemManagement'), 'item_mgmt');
const SupplierManagement = lazyWithRetry(() => import('./components/SupplierManagement'), 'supplier_mgmt');
const SalesManagement = lazyWithRetry(() => import('./components/SalesManagement'), 'sales_mgmt');
const CogsManagement = lazyWithRetry(() => import('./components/CogsManagement'), 'cogs_mgmt');
const ProcurementManagement = lazyWithRetry(() => import('./components/ProcurementManagement'), 'procurement_mgmt');
const PayrollManagement = lazyWithRetry(() => import('./components/PayrollManagement'), 'payroll_mgmt');
const ExpenseManagement = lazyWithRetry(() => import('./components/ExpenseManagement'), 'expense_mgmt');
const ProductionPlanning = lazyWithRetry(() => import('./components/ProductionPlanning'), 'production_mgmt');
const DailyWasteSurplusManagement = lazyWithRetry(
  () => import('./components/DailyWasteSurplusManagement'),
  'daily_waste_surplus_mgmt'
);
const DibalScaleManagement = lazyWithRetry(() => import('./components/DibalScaleManagement'), 'dibal_mgmt');
const CustomerManagement = lazyWithRetry(() => import('./components/CustomerManagement'), 'customer_mgmt');
const TreasuryManagement = lazyWithRetry(() => import('./components/TreasuryManagement'), 'treasury_mgmt');
const DatabaseServerPanel = lazyWithRetry(() => import('./components/DatabaseServerPanel'), 'db_server_panel');
const DatabaseBackupModal = lazyWithRetry(() => import('./components/DatabaseBackupModal'), 'db_backup_modal');
const OnlineChannelsHub = lazyWithRetry(() => import('./components/OnlineChannelsHub'), 'online_channels');
const SepidarPosManagement = lazyWithRetry(
  () => import('./components/SepidarPosManagement').then((m) => ({ default: m.SepidarPosManagement })),
  'sepidar_pos'
);
const SamanManagement = lazyWithRetry(
  () => import('./components/SamanManagement').then((m) => ({ default: m.SamanManagement })),
  'saman_mgmt'
);
const AccountingManagement = lazyWithRetry(() => import('./components/AccountingManagement'), 'accounting_mgmt');
import { OfflineErpQueueBanner } from './components/erp/OfflineErpQueueBanner';
import {
  canAccessTab,
  getFirstAllowedTab,
  isAdminUser,
  canWriteCollection,
  CLIENT_ONLY_DB_KEYS,
  type SystemTabId,
} from './shared/rbac';
import {
  DEFAULT_BRANCHES,
  DEFAULT_BRANCH_ID,
  canAccessBranch,
  getAllowedBranches,
} from './shared/branches';
import {
  BRANCH_SYNC_META_CACHE_VERSION,
  loadBranchSyncMetaFromIDB,
  saveBranchSyncMetaToIDB,
  loadOfflineOutboxFromIDB,
  clearOfflineOutboxInIDB,
} from './utils/idbStorage';
import {
  enqueueOfflineChanges,
  buildSyncPayloadsFromOutbox,
  applyServerDeltasToDb,
  countOutboxPendingOperations,
  downloadEmergencyOutboxJson,
} from './services/offlineOutbox';
import {
  fetchBootBundle,
  fetchPostgresStatus,
  fetchBranches,
  fetchCurrentUser,
  getCachedAuthUser,
  logoutFromPostgres,
  loadDatabaseBatchedFromPostgres,
  fetchDatabaseDeltasFromPostgres,
  fetchPostgresVersions,
  syncDeltaToPostgres,
  importDatabaseToPostgres,
  subscribeToDatabaseEvents,
  setSyncBranchId,
  type ServerDbStatus,
  type PublicUserSummary,
  type RecordPatchPayload,
  type BranchStatusItem,
  type DbRealtimeEventMessage,
  type DbCollectionManifestItem,
} from './services/postgresSyncService';

import { 
  Database, RefreshCw, LogOut, ChevronDown, CheckCircle, AlertTriangle, 
  Settings, FolderKanban, ShieldAlert, Wifi, WifiOff, FileJson, Upload, LayoutDashboard,
  Boxes, Users2, LineChart, Banknote, FileCheck, Landmark, GraduationCap, Coins, Download, Cloud, Check,
  Trash2, Calendar, Scale, Users, Server, HardDrive, Link, Copy, MoreVertical, X, Sun, Moon, Building2, ShoppingBag, BookOpen, Recycle
} from 'lucide-react';
import {
  toPersianDigits,
  toEnglishDigits,
  normalizeAccountingCode,
  getProductFormulaKey,
  getMaterialFormulaKey
} from './utils/persianUtils';
import { useTheme } from './utils/theme';

export default function ErpApp({
  onOpenPublicMenu,
  onOpenPublicShop,
}: {
  onOpenPublicMenu: (branchSlug?: string) => void;
  onOpenPublicShop: (branchSlug?: string) => void;
}) {
  return (
    <ToastProvider>
      <ErpApplication onOpenPublicMenu={onOpenPublicMenu} onOpenPublicShop={onOpenPublicShop} />
    </ToastProvider>
  );
}

function ErpTabFallback() {
  return (
    <div className="min-h-[360px] rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/60 flex items-center justify-center p-8" dir="rtl">
      <div className="flex flex-col items-center gap-2.5 text-slate-600 dark:text-zinc-300">
        <RefreshCw className="h-7 w-7 text-emerald-500 animate-spin" />
        <span className="text-xs font-bold">در حال بارگذاری بخش انتخاب‌شده...</span>
      </div>
    </div>
  );
}

function ErpApplication({
  onOpenPublicMenu,
  onOpenPublicShop,
}: {
  onOpenPublicMenu: (branchSlug?: string) => void;
  onOpenPublicShop: (branchSlug?: string) => void;
}) {
  const { isDark, toggleTheme } = useTheme();
  const feedback = useErpFeedback();
  const [db, setDb] = useState<AppDatabase | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [postLoginLoading, setPostLoginLoading] = useState<LoginDatabaseLoadingState | null>(null);
  const [onlineStoreRefreshTick, setOnlineStoreRefreshTick] = useState(0);

  // Enforce private noindex SEO metadata on /erp and all internal ERP views
  useEffect(() => {
    applyPageSeo({
      title: ROUTE_SEO_DEFAULTS.erp.title,
      description: ROUTE_SEO_DEFAULTS.erp.description,
      canonical: ROUTE_SEO_DEFAULTS.erp.canonical,
      robots: ROUTE_SEO_DEFAULTS.erp.robots,
      ogUrl: 'https://gattan.ir/erp',
      ogImage: 'https://gattan.ir/pwa-512x512.png',
      lang: 'fa',
      dir: 'rtl',
      jsonLd: null,
    });
  }, []);

  // Multi-Branch States
  const [branches, setBranches] = useState<BranchStatusItem[]>(() => getLocalBranches());
  const [activeBranchId, setActiveBranchIdState] = useState<string>(() => {
    const initial = getActiveBranchId();
    setSyncBranchId(initial);
    return initial;
  });
  const [isSwitchingBranch, setIsSwitchingBranch] = useState(false);
  const [showCopyFromBranchModal, setShowCopyFromBranchModal] = useState(false);
  const activeBranchIdRef = useRef<string>(activeBranchId);

  // PostgreSQL Shared Server & Offline-First States
  const browserOnline = useOnlineStatus();
  const [serverStatus, setServerStatus] = useState<ServerDbStatus | null>(null);
  const [publicUsers, setPublicUsers] = useState<PublicUserSummary[]>([]);
  const [pgSyncState, setPgSyncState] = useState<'synced' | 'syncing' | 'error' | 'offline'>('offline');
  const [lastPgSyncTime, setLastPgSyncTime] = useState('');
  const [showLocalMigrationBanner, setShowLocalMigrationBanner] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [backupRevision, setBackupRevision] = useState(0);
  const [pendingOutboxCount, setPendingOutboxCount] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);
  const [isRetryingOutbox, setIsRetryingOutbox] = useState(false);

  const lastSyncedDbRef = useRef<AppDatabase | null>(null);
  const latestDbRef = useRef<AppDatabase | null>(null);
  const collectionVersionsRef = useRef<Record<string, number>>({});
  const pgSyncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPgSyncInFlightRef = useRef(false);
  const pendingResyncRef = useRef(false);
  const pendingRemotePullRef = useRef(false);
  const isPullInFlightRef = useRef(false);
  const outboxFlushPromiseRef = useRef<Promise<{ ok: boolean; flushed: boolean; mergedKeys: string[] }> | null>(null);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bgArchiveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredLoadingKeysRef = useRef<Set<string>>(new Set());
  const hydrationSeqRef = useRef<number>(0);
  const currentUserRef = useRef<User | null>(null);
  const manualLoginStartedRef = useRef(false);
  const [isBootCheckingAuth, setIsBootCheckingAuth] = useState(true);
  const [bootRetrySeq, setBootRetrySeq] = useState(0);
  const serverMode: 'postgres' | 'local' =
    serverStatus?.mode === 'postgres' && serverStatus?.connected ? 'postgres' : 'local';

  const retryBootConnection = () => {
    manualLoginStartedRef.current = false;
    setPostLoginLoading(null);
    setIsBootCheckingAuth(true);
    setBootRetrySeq((seq) => seq + 1);
  };

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);
  
  // SQL Server Store Database States
  const [sqlServerUrl, setSqlServerUrl] = useState('');
  const [sqlServerApiKey, setSqlServerApiKey] = useState('');
  const [sqlServerAutoSync, setSqlServerAutoSync] = useState(true);
  const [isSqlServerTesting, setIsSqlServerTesting] = useState(false);
  const [isSqlServerSyncing, setIsSqlServerSyncing] = useState(false);
  const [sqlServerStatusMessage, setSqlServerStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);

  // App parameters
  const [activePeriodId, setActivePeriodId] = useState('p-1');
  const [activeTab, setActiveTab] = useState<string>('items');
  const [isOnline, setIsOnline] = useState(true);
  const [googleSheetsSyncStatus, setGoogleSheetsSyncStatus] = useState<'synced' | 'pending' | 'failed'>('synced');
  const [mobileHasSelectedForm, setMobileHasSelectedForm] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  
  // Modals
  const [showBackupPanel, setShowBackupPanel] = useState(false);
  const [showPeriodManager, setShowPeriodManager] = useState(false);
  const [newPeriodName, setNewPeriodName] = useState('');
  const [cleanupTargetPeriod, setCleanupTargetPeriod] = useState<Period | null>(null);
  const [cleanupConfirmInput, setCleanupConfirmInput] = useState<string>('');

  // Custom confirmation modal state for sandboxed iframe compatibility
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const [excelRestoreProgress, setExcelRestoreProgress] = useState<{
    title: string;
    stage: string;
    percent: number;
    detail?: string;
  } | null>(null);

  const askConfirm = (title: string, message: string, action: () => void) => {
    setConfirmModal({
      title,
      message,
      onConfirm: action
    });
  };

  // Period dates states & Shamsi Date Picker helpers
  const [newPeriodStartDate, setNewPeriodStartDate] = useState<string>('1405/01/01');
  const [newPeriodEndDate, setNewPeriodEndDate] = useState<string>('1405/12/29');
  const [editingPeriod, setEditingPeriod] = useState<Period | null>(null);
  const [editPeriodName, setEditPeriodName] = useState<string>('');
  const [editPeriodStartDate, setEditPeriodStartDate] = useState<string>('');
  const [editPeriodEndDate, setEditPeriodEndDate] = useState<string>('');

  // Full Period-to-Period Copy modal sub-view state
  const [showFullCopyPanel, setShowFullCopyPanel] = useState<boolean>(false);
  const [fullCopySourcePeriodId, setFullCopySourcePeriodId] = useState<string>('');
  const [fullCopyTargetPeriodId, setFullCopyTargetPeriodId] = useState<string>('');
  const [fullCopyScope, setFullCopyScope] = useState<FullPeriodCopyScope>('all');
  const [fullCopyMode, setFullCopyMode] = useState<'replace' | 'append'>('replace');
  const [fullCopyConfirmText, setFullCopyConfirmText] = useState<string>('');
  const [fullCopyResultMsg, setFullCopyResultMsg] = useState<{
    sourceName: string;
    targetId: string;
    targetName: string;
    totalCopied: number;
    totalSkipped: number;
    sectionsCount: number;
    breakdown: Array<{ section: string; title: string; copied: number; skipped: number }>;
  } | null>(null);

  const [openDatePickerId, setOpenDatePickerId] = useState<string | null>(null);
  const [pickerYear, setPickerYear] = useState<number>(1405);
  const [pickerMonth, setPickerMonth] = useState<number>(1);

  const isShamsiLeap = (jy: number): boolean => {
    const r = jy % 33;
    return r === 1 || r === 5 || r === 9 || r === 13 || r === 17 || r === 22 || r === 26 || r === 30;
  };

  const getShamsiMonthDays = (jy: number, jm: number): number => {
    if (jm >= 1 && jm <= 6) return 31;
    if (jm >= 7 && jm <= 11) return 30;
    if (jm === 12) {
      return isShamsiLeap(jy) ? 30 : 29;
    }
    return 30;
  };

  const jalaliToGregorian = (jy: number, jm: number, jd: number): Date => {
    const jy_offset = jy - 979;
    const jm_offset = jm - 1;
    const jd_offset = jd - 1;

    let j_day_no = 365 * jy_offset + Math.floor(jy_offset / 33) * 8 + Math.floor(((jy_offset % 33) + 3) / 4);
    for (let i = 0; i < jm_offset; ++i) {
      j_day_no += (i < 6) ? 31 : 30;
    }
    j_day_no += jd_offset;

    let g_day_no = j_day_no + 79;

    let gy = 1600 + 400 * Math.floor(g_day_no / 146097);
    g_day_no = g_day_no % 146097;

    let leap = true;
    if (g_day_no >= 36525) {
      g_day_no--;
      gy += 100 * Math.floor(g_day_no / 36524);
      g_day_no = g_day_no % 36524;

      if (g_day_no >= 365) {
        g_day_no++;
      } else {
        leap = false;
      }
    }

    gy += 4 * Math.floor(g_day_no / 1461);
    g_day_no = g_day_no % 1461;

    if (g_day_no >= 366) {
      leap = false;
      g_day_no--;
      gy += Math.floor(g_day_no / 365);
      g_day_no = g_day_no % 365;
    }

    let gd = g_day_no + 1;
    const sal_g = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let gm = 0;
    for (let i = 1; i <= 12; i++) {
      if (gd <= sal_g[i]) {
        gm = i;
        break;
      }
      gd -= sal_g[i];
    }
    return new Date(gy, gm - 1, gd);
  };

  const getShamsiWeekdayStart = (jy: number, jm: number): number => {
    const gd = jalaliToGregorian(jy, jm, 1);
    const gDay = gd.getDay();
    return (gDay + 1) % 7;
  };

  const renderShamsiDatePicker = (
    id: string,
    label: string,
    value: string,
    onChange: (val: string) => void
  ) => {
    const parts = value.split('/');
    const currentY = parseInt(parts[0]) || 1405;
    const currentM = parseInt(parts[1]) || 1;
    const currentD = parseInt(parts[2]) || 1;

    const daysCount = getShamsiMonthDays(pickerYear, pickerMonth);
    const startWeekday = getShamsiWeekdayStart(pickerYear, pickerMonth);

    const monthNames = [
      'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
      'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'
    ];

    const days = [];
    for (let i = 0; i < startWeekday; i++) {
      days.push(null);
    }
    for (let i = 1; i <= daysCount; i++) {
      days.push(i);
    }

    const togglePicker = () => {
      if (openDatePickerId === id) {
        setOpenDatePickerId(null);
      } else {
        setOpenDatePickerId(id);
        setPickerYear(currentY);
        setPickerMonth(currentM);
      }
    };

    const handleSelectDay = (day: number) => {
      const yy = pickerYear;
      const mm = String(pickerMonth).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      onChange(`${yy}/${mm}/${dd}`);
      setOpenDatePickerId(null);
    };

    return (
      <div className="relative space-y-1.5 text-right font-sans" dir="rtl">
        <label className="block text-[10.5px] font-bold text-zinc-400">{label}</label>
        <div className="relative">
          <input
            type="text"
            readOnly
            onClick={togglePicker}
            value={toPersianDigits(value)}
            className="w-full px-3 py-2 bg-zinc-900 border border-zinc-800 rounded-xl text-xs text-zinc-100 placeholder-zinc-600 focus:border-emerald-500 outline-none transition-all font-mono font-bold cursor-pointer"
          />
          <Calendar className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500 pointer-events-none" />
        </div>

        {openDatePickerId === id && (
          <div className="absolute z-50 mt-1 w-64 bg-zinc-950 border border-zinc-800 rounded-2xl p-3 shadow-2xl space-y-3 font-sans animate-fade-in">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  if (pickerMonth === 12) {
                    setPickerMonth(1);
                    setPickerYear(prev => prev + 1);
                  } else {
                    setPickerMonth(prev => prev + 1);
                  }
                }}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white transition-colors"
              >
                &lt;
              </button>
              <span className="text-xs font-black text-white">
                {monthNames[pickerMonth - 1]} {toPersianDigits(String(pickerYear))}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (pickerMonth === 1) {
                    setPickerMonth(12);
                    setPickerYear(prev => prev - 1);
                  } else {
                    setPickerMonth(prev => prev - 1);
                  }
                }}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white transition-colors"
              >
                &gt;
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[10px] text-zinc-500 font-bold border-b border-zinc-900 pb-1.5">
              <span>ش</span>
              <span>ی</span>
              <span>د</span>
              <span>س</span>
              <span>چ</span>
              <span>پ</span>
              <span>ج</span>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-xs">
              {days.map((day, idx) => {
                if (day === null) return <span key={`empty-${idx}`} />;
                const isSelected = pickerYear === currentY && pickerMonth === currentM && day === currentD;
                return (
                  <button
                    key={`day-${day}`}
                    type="button"
                    onClick={() => handleSelectDay(day)}
                    className={`h-7 w-7 rounded-lg flex items-center justify-center font-bold font-mono transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-600 text-white'
                        : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {toPersianDigits(String(day))}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  const handleStartEditPeriod = (p: Period) => {
    setEditingPeriod(p);
    setEditPeriodName(p.name);
    setEditPeriodStartDate(p.startDate || '1405/01/01');
    setEditPeriodEndDate(p.endDate || '1405/12/29');
  };

  const handleSaveEditPeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!db || !editingPeriod) return;
    const updatedPeriods = db.periods.map(p => {
      if (p.id === editingPeriod.id) {
        return {
          ...p,
          name: editPeriodName.trim(),
          startDate: toEnglishDigits(editPeriodStartDate).trim(),
          endDate: toEnglishDigits(editPeriodEndDate).trim()
        };
      }
      return p;
    });
    handleUpdateDatabase({
      ...db,
      periods: updatedPeriods
    });
    setEditingPeriod(null);
    feedback.success('تغییرات دوره مالی با موفقیت ذخیره شد.');
  };

  // Sync SQL Server initial configuration from loaded database
  useEffect(() => {
    if (db?.sqlServerConfig) {
      if (db.sqlServerConfig.serverUrl) setSqlServerUrl(db.sqlServerConfig.serverUrl);
      if (db.sqlServerConfig.apiKey) setSqlServerApiKey(db.sqlServerConfig.apiKey);
      if (db.sqlServerConfig.autoSync !== undefined) setSqlServerAutoSync(db.sqlServerConfig.autoSync);
    }
  }, [db?.sqlServerConfig]);

  const handleTestSqlServerConnection = async () => {
    if (!sqlServerUrl.trim()) {
      feedback.warning('لطفاً ابتدا آدرس سرور فروشگاه را وارد نمایید (مانند: http://localhost:5000/api یا http://192.168.1.100:5000/api)');
      return;
    }
    setIsSqlServerTesting(true);
    setSqlServerStatusMessage({ type: 'info', text: 'درحال بررسی ارتباط با سرور دیتابیس فروشگاه...' });
    try {
      const result = await testSqlServerConnection(sqlServerUrl.trim(), sqlServerApiKey.trim());
      if (result.success) {
        setSqlServerStatusMessage({ type: 'success', text: result.message });
        if (db) {
          const updated: AppDatabase = {
            ...db,
            sqlServerConfig: {
              ...db.sqlServerConfig,
              serverUrl: sqlServerUrl.trim(),
              apiKey: sqlServerApiKey.trim(),
              autoSync: sqlServerAutoSync,
              status: 'connected',
              lastSyncTime: new Date().toISOString()
            }
          };
          handleUpdateDatabase(updated);
        }
      } else {
        setSqlServerStatusMessage({ type: 'error', text: result.message });
      }
    } catch (err: any) {
      setSqlServerStatusMessage({ type: 'error', text: err.message || 'خطا در ارتباط با سرور' });
    } finally {
      setIsSqlServerTesting(false);
    }
  };

  const handleSaveToSqlServer = async () => {
    if (!sqlServerUrl.trim()) {
      feedback.warning('لطفاً ابتدا آدرس سرور فروشگاه را وارد نمایید.');
      return;
    }
    if (!db) return;
    setIsSqlServerSyncing(true);
    setSqlServerStatusMessage({ type: 'info', text: 'درحال ارسال و ذخیره داده‌ها در دیتابیس SQL Server فروشگاه...' });
    try {
      const result = await pushToSqlServer(sqlServerUrl.trim(), db, sqlServerApiKey.trim());
      if (result.success) {
        setSqlServerStatusMessage({ type: 'success', text: result.message });
        const updated: AppDatabase = {
          ...db,
          sqlServerConfig: {
            ...db.sqlServerConfig,
            serverUrl: sqlServerUrl.trim(),
            apiKey: sqlServerApiKey.trim(),
            autoSync: sqlServerAutoSync,
            status: 'connected',
            lastSyncTime: new Date().toISOString()
          }
        };
        handleUpdateDatabase(updated);
        feedback.success('بانک اطلاعاتی با موفقیت در SQL Server فروشگاه ذخیره گردید.');
      } else {
        setSqlServerStatusMessage({ type: 'error', text: result.message });
        feedback.error(result.message);
      }
    } catch (err: any) {
      const msg = err.message || 'خطا در ذخیره‌سازی';
      setSqlServerStatusMessage({ type: 'error', text: msg });
      feedback.error(`خطا در ذخیره داده در SQL Server: ${msg}`);
    } finally {
      setIsSqlServerSyncing(false);
    }
  };

  const handleRestoreFromSqlServer = async () => {
    if (!sqlServerUrl.trim()) {
      feedback.warning('لطفاً ابتدا آدرس سرور فروشگاه را وارد نمایید.');
      return;
    }
    askConfirm(
      'بازیابی از SQL Server فروشگاه',
      'آیا از بازیابی داده‌ها از SQL Server فروشگاه اطمینان دارید؟ تمام داده‌های محلی فعلی با داده‌های سرور جایگزین خواهند شد.',
      async () => {
        setIsSqlServerSyncing(true);
        setSqlServerStatusMessage({ type: 'info', text: 'درحال بارگیری داده‌ها از SQL Server فروشگاه...' });
        try {
          const result = await pullFromSqlServer(sqlServerUrl.trim(), sqlServerApiKey.trim());
          if (result.success && result.data) {
            handleUpdateDatabase(result.data);
            setSqlServerStatusMessage({ type: 'success', text: result.message });
            feedback.success('بانک اطلاعاتی با موفقیت از SQL Server بازیابی و سیستم به‌روزرسانی شد.');
          } else {
            setSqlServerStatusMessage({ type: 'error', text: result.message });
            feedback.error(result.message);
          }
        } catch (err: any) {
          const msg = err.message || 'خطا در بازیابی';
          setSqlServerStatusMessage({ type: 'error', text: msg });
          feedback.error(`خطا در بازیابی از SQL Server: ${msg}`);
        } finally {
          setIsSqlServerSyncing(false);
        }
      }
    );
  };

  const handleDownloadSqlServerScript = () => {
    downloadSqlServerDDLScript();
  };

  const selectActivePeriod = (periodId: string, branchIdOverride?: string) => {
    const cleanPeriod = String(periodId || '').trim();
    if (!cleanPeriod) return;
    const targetBranch = String(branchIdOverride || activeBranchIdRef.current || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
    setActivePeriodId(cleanPeriod);
    setSavedPeriodIdForBranch(targetBranch, cleanPeriod);
  };

  const resolveValidPeriodIdForBranch = (targetDb: AppDatabase, branchId: string): string => {
    const periods = Array.isArray(targetDb.periods) ? targetDb.periods : [];
    if (periods.length === 0) return 'p-1';
    const savedForBranch = getSavedPeriodIdForBranch(branchId);
    if (savedForBranch && periods.some((p) => p.id === savedForBranch)) {
      return savedForBranch;
    }
    if (targetDb.selectedPeriodId && periods.some((p) => p.id === targetDb.selectedPeriodId)) {
      return targetDb.selectedPeriodId;
    }
    return periods[0].id;
  };

  const persistBranchSyncMeta = (
    branchId: string,
    versions: Record<string, number>,
    hydratedFull: boolean
  ) => {
    saveBranchSyncMetaToIDB(branchId, {
      branchId,
      versions: { ...versions },
      hydratedFull,
      lastSyncedAt: new Date().toISOString(),
      cacheVersion: BRANCH_SYNC_META_CACHE_VERSION,
    }).catch(() => {});
  };

  const persistBranchDbAndMetaAtomically = async (
    branchId: string,
    targetDb: AppDatabase,
    versions: Record<string, number>,
    hydratedFull: boolean
  ): Promise<boolean> => {
    try {
      return await saveDatabaseWithSyncMetaNow(targetDb, branchId, {
        branchId,
        versions: { ...versions },
        hydratedFull,
        lastSyncedAt: new Date().toISOString(),
        cacheVersion: BRANCH_SYNC_META_CACHE_VERSION,
      });
    } catch {
      return false;
    }
  };

  const isUniqueIdRecordArray = (val: unknown): val is Array<Record<string, unknown>> => {
    if (!Array.isArray(val)) return false;
    const seen = new Set<string>();
    for (let i = 0; i < val.length; i++) {
      const item = val[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const rawId = (item as Record<string, unknown>).id;
      if (typeof rawId !== 'string' || !rawId.trim()) return false;
      const cleanId = rawId.trim();
      if (seen.has(cleanId)) return false;
      seen.add(cleanId);
    }
    return true;
  };

  const areRecordsStructurallyEqual = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
    if (a === b) return true;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      const va = a[k];
      const vb = b[k];
      if (va === vb) continue;
      if (va && vb && typeof va === 'object' && typeof vb === 'object') {
        if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
      } else {
        return false;
      }
    }
    return true;
  };

  const pullRemoteDeltasNow = async (): Promise<boolean> => {
    const user = currentUserRef.current;
    const base = latestDbRef.current;
    if (!user || !base) return false;

    if (isPgSyncInFlightRef.current || pgSyncTimeoutRef.current) {
      pendingRemotePullRef.current = true;
      return false;
    }
    if (isPullInFlightRef.current) return false;

    const targetBranchId = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    isPullInFlightRef.current = true;
    try {
      const deltaRes = await fetchDatabaseDeltasFromPostgres(
        collectionVersionsRef.current,
        targetBranchId
      );
      if (deltaRes.status === 401) {
        setCurrentUser(null);
        return false;
      }
      if (!deltaRes.ok) return false;

      // Ensure branch didn't switch while request was in flight AND server confirmed same branch
      if (
        activeBranchIdRef.current !== targetBranchId ||
        (deltaRes.branchId && deltaRes.branchId !== targetBranchId)
      ) {
        return false;
      }

      const deferredInFlight = deferredLoadingKeysRef.current;
      const mergedFullCollections: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(deltaRes.fullCollections || {})) {
        if (!deferredInFlight.has(k)) mergedFullCollections[k] = v;
      }
      const filteredRecordDeltas: typeof deltaRes.recordDeltas = {};
      for (const [k, v] of Object.entries(deltaRes.recordDeltas || {})) {
        if (!deferredInFlight.has(k)) filteredRecordDeltas[k] = v;
      }
      const mergedRemoteVersions: Record<string, number> = {};
      for (const [k, v] of Object.entries(deltaRes.versions || {})) {
        if (!deferredInFlight.has(k)) mergedRemoteVersions[k] = v;
      }
      const eligibleDeferredFullKeys = (deltaRes.deferredFullKeys || []).filter(
        (item) => !deferredInFlight.has(item.key)
      );
      if (eligibleDeferredFullKeys.length > 0) {
        const deferredRes = await loadDatabaseBatchedFromPostgres(targetBranchId, {
          keysToLoad: eligibleDeferredFullKeys,
          includeUsersAndRoles: false,
          concurrency: 1,
        });
        if (!deferredRes.ok || activeBranchIdRef.current !== targetBranchId) {
          return false;
        }
        Object.assign(mergedFullCollections, deferredRes.collections);
        Object.assign(mergedRemoteVersions, deferredRes.versions);
      }

      const latestBase = latestDbRef.current || base;
      const { nextDb, changedKeys } = applyServerDeltasToDb(
        latestBase,
        filteredRecordDeltas,
        mergedFullCollections
      );

      const mergedVersions = {
        ...collectionVersionsRef.current,
        ...mergedRemoteVersions,
      };
      collectionVersionsRef.current = mergedVersions;

      if (changedKeys.length > 0) {
        const sanitized = sanitizeChangedCollections(latestBase, nextDb);
        lastSyncedDbRef.current = sanitized;
        latestDbRef.current = sanitized;
        setDb(sanitized);
        await persistBranchDbAndMetaAtomically(
          targetBranchId,
          sanitized,
          mergedVersions,
          deferredLoadingKeysRef.current.size === 0
        );
        setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
        if (sanitized.periods && sanitized.periods.length > 0) {
          const validPid = resolveValidPeriodIdForBranch(sanitized, targetBranchId);
          if (!sanitized.periods.some((p) => p.id === activePeriodId)) {
            selectActivePeriod(validPid, targetBranchId);
          }
        }
      }
      return true;
    } catch {
      return false;
    } finally {
      isPullInFlightRef.current = false;
    }
  };

  const flushOfflineOutboxNow = async (
    branchIdOverride?: string
  ): Promise<{ ok: boolean; flushed: boolean; mergedKeys: string[] }> => {
    if (outboxFlushPromiseRef.current) {
      return outboxFlushPromiseRef.current;
    }

    const run = async (): Promise<{ ok: boolean; flushed: boolean; mergedKeys: string[] }> => {
      const branchId = branchIdOverride || activeBranchIdRef.current || DEFAULT_BRANCH_ID;
      const outbox = await loadOfflineOutboxFromIDB(branchId);
      const pendingCount = countOutboxPendingOperations(outbox);
      if (activeBranchIdRef.current === branchId) {
        setPendingOutboxCount(pendingCount);
      }
      if (!outbox || pendingCount === 0) {
        return { ok: true, flushed: false, mergedKeys: [] };
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setPgSyncState('offline');
        return { ok: false, flushed: false, mergedKeys: [] };
      }

      const { changes, recordPatches, baseVersions, touchedKeys } = buildSyncPayloadsFromOutbox(outbox);
      if (touchedKeys.length === 0) {
        await clearOfflineOutboxInIDB(branchId);
        if (activeBranchIdRef.current === branchId) {
          setPendingOutboxCount(0);
        }
        return { ok: true, flushed: false, mergedKeys: [] };
      }

      setPgSyncState('syncing');
      try {
        const res = await syncDeltaToPostgres(changes, baseVersions, recordPatches, branchId);
        if (res.status === 401) {
          setCurrentUser(null);
          setPgSyncState('offline');
          return { ok: false, flushed: false, mergedKeys: [] };
        }

        const isStillSameBranch = activeBranchIdRef.current === branchId;
        if (isStillSameBranch && res.versions && Object.keys(res.versions).length > 0) {
          collectionVersionsRef.current = {
            ...collectionVersionsRef.current,
            ...res.versions,
          };
        }

        if (res.ok) {
          await clearOfflineOutboxInIDB(branchId);
          if (isStillSameBranch) {
            setPendingOutboxCount(0);
            persistBranchSyncMeta(branchId, collectionVersionsRef.current, true);
            setPgSyncState('synced');
            setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
            setSyncNotice(null);
          }
          return { ok: true, flushed: true, mergedKeys: res.mergedKeys || [] };
        }

        if (res.status === 409 && res.conflicts.length > 0) {
          if (isStillSameBranch) {
            const currentLatest = latestDbRef.current;
            if (currentLatest) {
              const reconciled = sanitizeChangedCollections(currentLatest, {
                ...currentLatest,
                ...res.conflictedCollections,
              } as AppDatabase);
              lastSyncedDbRef.current = reconciled;
              latestDbRef.current = reconciled;
              setDb(reconciled);
              saveDatabase(reconciled, { skipLocalStorage: true, branchId });
            }
          }
          await clearOfflineOutboxInIDB(branchId);
          if (isStillSameBranch) {
            setPendingOutboxCount(0);
            persistBranchSyncMeta(branchId, collectionVersionsRef.current, true);
            setPgSyncState('synced');
            setSyncNotice('تغییرات هم‌زمان کاربر دیگر از سرور بارگیری و ادغام شد.');
          }
          return { ok: true, flushed: true, mergedKeys: [] };
        }

        setPgSyncState('error');
        if (res.error) setSyncNotice(res.error);
        return { ok: false, flushed: false, mergedKeys: [] };
      } catch (err: any) {
        const offline = typeof navigator !== 'undefined' && !navigator.onLine;
        setPgSyncState(offline ? 'offline' : 'error');
        if (!offline && err?.message) {
          setSyncNotice(String(err.message));
        }
        return { ok: false, flushed: false, mergedKeys: [] };
      }
    };

    const p = run().finally(() => {
      outboxFlushPromiseRef.current = null;
    });
    outboxFlushPromiseRef.current = p;
    return p;
  };

  // Automatic background recovery when a transient sync error occurs while outbox has pending edits
  useEffect(() => {
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    if (pgSyncState !== 'error' || serverMode !== 'postgres' || !currentUser || !browserOnline) {
      return;
    }
    autoRetryTimerRef.current = setTimeout(() => {
      autoRetryTimerRef.current = null;
      if (isPgSyncInFlightRef.current || outboxFlushPromiseRef.current) return;
      flushOfflineOutboxNow(activeBranchIdRef.current || DEFAULT_BRANCH_ID).catch(() => {});
    }, 8_000);
    return () => {
      if (autoRetryTimerRef.current) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
    };
  }, [pgSyncState, serverMode, currentUser?.id, browserOnline, pendingOutboxCount]);

  const hydrateFromPostgres = async (
    user: User,
    fallbackLocalDb?: AppDatabase | null,
    branchIdOverride?: string,
    options?: {
      forceFull?: boolean;
      onStage?: (
        stage: 'cache_outbox' | 'load_data' | 'workspace',
        detail?: string,
        progress?: number
      ) => void;
    }
  ): Promise<{
    ok: boolean;
    status?: number;
    error?: string;
    statsDetail?: string;
    mode?: 'delta' | 'full' | 'partial' | 'empty' | 'offline_cache';
  }> => {
    const targetBranchId = branchIdOverride || activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    const myHydrationSeq = ++hydrationSeqRef.current;
    const isStaleHydration = () =>
      hydrationSeqRef.current !== myHydrationSeq || activeBranchIdRef.current !== targetBranchId;

    if (bgArchiveTimerRef.current) {
      clearTimeout(bgArchiveTimerRef.current);
      bgArchiveTimerRef.current = null;
    }
    deferredLoadingKeysRef.current.clear();

    const startBackgroundDeferredHydration = async (
      itemsToStream: DbCollectionManifestItem[],
      attempt = 1
    ): Promise<void> => {
      if (isStaleHydration() || itemsToStream.length === 0) return;
      const remainingFailed: DbCollectionManifestItem[] = [];

      const orderedItems = [...itemsToStream].sort(
        (a, b) => (Number(a.itemCount) || 0) - (Number(b.itemCount) || 0)
      );
      for (const item of orderedItems) {
        if (isStaleHydration()) return;
        const bgRes = await loadDatabaseBatchedFromPostgres(targetBranchId, {
          keysToLoad: [item],
          includeUsersAndRoles: false,
          concurrency: 2,
        });
        if (isStaleHydration()) return;

        if (!bgRes.ok) {
          remainingFailed.push(item);
          continue;
        }

        const loadedVal = bgRes.collections[item.key];
        const loadedVer =
          typeof bgRes.versions[item.key] === 'number' ? bgRes.versions[item.key] : item.version;

        const currentBase = latestDbRef.current;
        if (currentBase && loadedVal !== undefined) {
          const nextWithDeferred = sanitizeChangedCollections(currentBase, {
            ...currentBase,
            [item.key]: loadedVal,
          } as AppDatabase);
          latestDbRef.current = nextWithDeferred;
          if (lastSyncedDbRef.current) {
            lastSyncedDbRef.current = {
              ...lastSyncedDbRef.current,
              [item.key]: (nextWithDeferred as any)[item.key],
            };
          } else {
            lastSyncedDbRef.current = nextWithDeferred;
          }
          setDb(nextWithDeferred);
        }

        collectionVersionsRef.current = {
          ...collectionVersionsRef.current,
          [item.key]: loadedVer,
        };
        deferredLoadingKeysRef.current.delete(item.key);
        // Yield briefly between deferred collections so the workspace remains responsive
        await new Promise((resolve) => setTimeout(resolve, 16));
      }

      if (isStaleHydration()) return;

      if (remainingFailed.length === 0 && deferredLoadingKeysRef.current.size === 0) {
        const finalDb = latestDbRef.current;
        if (finalDb) {
          await persistBranchDbAndMetaAtomically(
            targetBranchId,
            finalDb,
            collectionVersionsRef.current,
            true
          );
        }
        setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
      } else if (remainingFailed.length > 0 && attempt < 3) {
        bgArchiveTimerRef.current = setTimeout(() => {
          bgArchiveTimerRef.current = null;
          void startBackgroundDeferredHydration(remainingFailed, attempt + 1);
        }, 10_000 * attempt);
      }
    };

    const formatDbSummary = (targetDb: AppDatabase): string => {
      const pCount = Array.isArray(targetDb.products) ? targetDb.products.length : 0;
      const cCount = Array.isArray(targetDb.customers) ? targetDb.customers.length : 0;
      const perCount = Array.isArray(targetDb.periods) ? targetDb.periods.length : 0;
      return `${toPersianDigits(pCount)} کالا · ${toPersianDigits(cCount)} مشتری · ${toPersianDigits(perCount)} دوره مالی`;
    };

    try {
      setPgSyncState('syncing');
      options?.onStage?.('cache_outbox', 'بررسی حافظه محلی مرورگر و صف تغییرات آفلاین...', 50);

      // 1) Read local IDB cache, version metadata, and any pending offline outbox in parallel
      const [cachedLocal, cachedMeta, existingOutbox] = await Promise.all([
        fallbackLocalDb ? Promise.resolve(fallbackLocalDb) : loadDatabaseAsync(targetBranchId).catch(() => null),
        loadBranchSyncMetaFromIDB(targetBranchId),
        loadOfflineOutboxFromIDB(targetBranchId),
      ]);
      if (isStaleHydration()) {
        return { ok: false, error: 'درخواست قبلی به‌دلیل تغییر شعبه لغو شد.' };
      }

      // 2) Flush durable offline outbox BEFORE pulling from server so offline entries are NEVER overwritten
      const outboxPending = countOutboxPendingOperations(existingOutbox);
      setPendingOutboxCount(outboxPending);
      if (outboxPending > 0) {
        options?.onStage?.(
          'cache_outbox',
          `ارسال ${toPersianDigits(outboxPending)} تغییر ذخیره‌شده در صف آفلاین به سرور...`,
          58
        );
        if (cachedLocal) {
          latestDbRef.current = cachedLocal;
          lastSyncedDbRef.current = cachedLocal;
          setDb(cachedLocal);
        }
        const flushRes = await flushOfflineOutboxNow(targetBranchId);
        if (isStaleHydration()) {
          return { ok: false, error: 'درخواست قبلی به‌دلیل تغییر شعبه لغو شد.' };
        }
        if (!flushRes.ok) {
          // Server still unreachable; keep user seamlessly working on cached local data
          if (cachedLocal) {
            selectActivePeriod(resolveValidPeriodIdForBranch(cachedLocal, targetBranchId), targetBranchId);
            options?.onStage?.('workspace', 'اتصال ناپایدار بود؛ ادامه با حافظه محلی شعبه', 94);
            return { ok: true, mode: 'offline_cache', statsDetail: formatDbSummary(cachedLocal) };
          }
          return { ok: false, error: 'ارتباط با سرور برای همگام‌سازی صف آفلاین برقرار نشد.' };
        }
      }

      // 3) Fast Version-Diff Hydration ONLY when this device already has a valid, atomically committed full cache
      const cachedHasValidPeriods =
        Boolean(cachedLocal) &&
        Array.isArray(cachedLocal?.periods) &&
        cachedLocal.periods.length > 0;
      const hasUsableCache =
        !options?.forceFull &&
        cachedHasValidPeriods &&
        Boolean(cachedMeta?.hydratedFull) &&
        cachedMeta?.branchId === targetBranchId &&
        cachedMeta?.cacheVersion === BRANCH_SYNC_META_CACHE_VERSION &&
        Object.keys(cachedMeta?.versions || {}).length > 0;

      if (hasUsableCache && cachedLocal && cachedMeta) {
        options?.onStage?.('load_data', 'دریافت تغییرات جدید از سرور PostgreSQL...', 72);
        const deltaRes = await fetchDatabaseDeltasFromPostgres(cachedMeta.versions, targetBranchId);
        if (isStaleHydration()) {
          return { ok: false, error: 'درخواست قبلی به‌دلیل تغییر شعبه لغو شد.' };
        }
        if (deltaRes.status === 401) {
          return {
            ok: false,
            status: 401,
            error: deltaRes.error || 'نشست کاربری منقضی شده است. لطفاً مجدداً وارد شوید.',
          };
        }
        if (
          deltaRes.ok &&
          (!deltaRes.branchId || deltaRes.branchId === targetBranchId) &&
          Object.keys(deltaRes.versions || {}).length > 0
        ) {
          const combinedFullCollections: Record<string, unknown> = {
            ...deltaRes.fullCollections,
          };
          const combinedVersions: Record<string, number> = {
            ...cachedMeta.versions,
            ...deltaRes.versions,
          };

          let deferredOk = true;
          let bgDeferredFromDelta: DbCollectionManifestItem[] = [];
          if (deltaRes.deferredFullKeys && deltaRes.deferredFullKeys.length > 0) {
            const blockingDeferred: DbCollectionManifestItem[] = [];
            for (const item of deltaRes.deferredFullKeys) {
              if (item.isChunked || (item.isRecordStore && item.itemCount >= 2_000)) {
                bgDeferredFromDelta.push(item);
                deferredLoadingKeysRef.current.add(item.key);
                // Keep unfinished mega-collections out of saved versions so they resume safely
                delete combinedVersions[item.key];
              } else {
                blockingDeferred.push(item);
              }
            }

            if (blockingDeferred.length > 0) {
              options?.onStage?.(
                'load_data',
                `دریافت ${toPersianDigits(blockingDeferred.length)} بخش به‌روزرسانی‌شده از PostgreSQL...`,
                78
              );
              const deferredRes = await loadDatabaseBatchedFromPostgres(targetBranchId, {
                keysToLoad: blockingDeferred,
                includeUsersAndRoles: false,
                onProgress: (done, total) => {
                  const pct = 78 + Math.round((done / Math.max(1, total)) * 11);
                  options?.onStage?.(
                    'load_data',
                    `دریافت بخش‌های تغییریافته (${toPersianDigits(done)} از ${toPersianDigits(total)})...`,
                    pct
                  );
                },
              });
              if (isStaleHydration()) {
                return { ok: false, error: 'درخواست قبلی به‌دلیل تغییر شعبه لغو شد.' };
              }
              if (deferredRes.status === 401) {
                return {
                  ok: false,
                  status: 401,
                  error: deferredRes.error || 'نشست کاربری منقضی شده است. لطفاً مجدداً وارد شوید.',
                };
              }
              if (deferredRes.ok) {
                Object.assign(combinedFullCollections, deferredRes.collections);
                Object.assign(combinedVersions, deferredRes.versions);
              } else {
                deferredOk = false;
              }
            }
          }

          if (deferredOk) {
            options?.onStage?.('workspace', 'تطبیق نسخه‌ها و آماده‌سازی دوره مالی فعال...', 90);
            const { nextDb, changedKeys } = applyServerDeltasToDb(
              cachedLocal,
              deltaRes.recordDeltas,
              combinedFullCollections
            );
            const merged =
              changedKeys.length > 0
                ? sanitizeChangedCollections(cachedLocal, nextDb)
                : cachedLocal;

            lastSyncedDbRef.current = merged;
            latestDbRef.current = merged;
            collectionVersionsRef.current = combinedVersions;
            setDb(merged);
            if (changedKeys.length > 0) {
              // Persist updated local cache in background so dashboard renders immediately
              void persistBranchDbAndMetaAtomically(targetBranchId, merged, combinedVersions, true);
            } else {
              // Zero deltas changed on server: only refresh lightweight sync metadata without rewriting the full DB blob
              void saveBranchSyncMetaToIDB(targetBranchId, {
                branchId: targetBranchId,
                versions: { ...combinedVersions },
                hydratedFull: true,
                lastSyncedAt: new Date().toISOString(),
                cacheVersion: BRANCH_SYNC_META_CACHE_VERSION,
              }).catch(() => {});
            }
            setShowLocalMigrationBanner(false);
            setPgSyncState('synced');
            setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));

            if (merged.periods && merged.periods.length > 0) {
              selectActivePeriod(resolveValidPeriodIdForBranch(merged, targetBranchId), targetBranchId);
            }
            if (bgDeferredFromDelta.length > 0) {
              void startBackgroundDeferredHydration(bgDeferredFromDelta, 1);
            }
            const statsDetail = formatDbSummary(merged);
            options?.onStage?.('workspace', statsDetail, 96);
            return { ok: true, mode: 'delta', statsDetail };
          }
        }
      }

      // 4) Low-RAM Batched & Paginated Full Branch Hydration from PostgreSQL
      options?.onStage?.(
        'load_data',
        'دریافت فهرست جداول و بارگذاری مرحله‌ای داده‌ها از PostgreSQL...',
        58
      );

      const res = await loadDatabaseBatchedFromPostgres(targetBranchId, {
        deferLargeThresholdItems: 2_000,
        onProgress: (done, total) => {
          const pct = 60 + Math.round((done / Math.max(1, total)) * 28);
          options?.onStage?.(
            'load_data',
            `دریافت مرحله‌ای جداول از PostgreSQL (${toPersianDigits(done)} از ${toPersianDigits(total)})...`,
            pct
          );
        },
      });
      if (isStaleHydration()) {
        return { ok: false, error: 'درخواست قبلی به‌دلیل تغییر شعبه لغو شد.' };
      }
      if (!res.ok) {
        setPgSyncState('error');
        return {
          ok: false,
          status: res.status,
          error: res.error || 'خطا در دریافت اطلاعات از پایگاه داده PostgreSQL.',
        };
      }
      if (res.branchId && res.branchId !== targetBranchId) {
        setPgSyncState('error');
        return {
          ok: false,
          error: 'عدم تطابق شناسه شعبه در پاسخ سرور. لطفاً مجدداً تلاش کنید.',
        };
      }

      options?.onStage?.('workspace', 'اعتبارسنجی ساختار جداول و انتخاب دوره مالی فعال...', 90);

      if (res.isEmpty) {
        if (targetBranchId === DEFAULT_BRANCH_ID) {
          const localSource = cachedLocal || getInitialDatabase();
          const sanitizedLocal = sanitizeAndMergeDatabase(localSource);
          latestDbRef.current = sanitizedLocal;
          lastSyncedDbRef.current = null;
          collectionVersionsRef.current = res.versions || {};
          setDb(sanitizedLocal);
          setPgSyncState('synced');
          if (sanitizedLocal.periods && sanitizedLocal.periods.length > 0) {
            selectActivePeriod(resolveValidPeriodIdForBranch(sanitizedLocal, targetBranchId), targetBranchId);
          }
          if (isAdminUser(user)) {
            setShowLocalMigrationBanner(true);
          }
          const statsDetail = formatDbSummary(sanitizedLocal);
          options?.onStage?.('workspace', statsDetail, 96);
          return { ok: true, mode: 'empty', statsDetail };
        } else {
          const blankBranchDb = createBlankBranchDatabase(
            (res.collections?.users as User[] | undefined) || db?.users,
            (res.collections?.roles as any) || db?.roles
          );
          latestDbRef.current = blankBranchDb;
          lastSyncedDbRef.current = blankBranchDb;
          collectionVersionsRef.current = res.versions || {};
          setDb(blankBranchDb);
          await persistBranchDbAndMetaAtomically(targetBranchId, blankBranchDb, res.versions || {}, true);
          setShowLocalMigrationBanner(false);
          setPgSyncState('synced');
          setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
          if (blankBranchDb.periods[0]) {
            selectActivePeriod(blankBranchDb.periods[0].id, targetBranchId);
          }
          const statsDetail = formatDbSummary(blankBranchDb);
          options?.onStage?.('workspace', statsDetail, 96);
          return { ok: true, mode: 'empty', statsDetail };
        }
      }

      const deferredItems = Array.isArray(res.deferredItems) ? res.deferredItems : [];
      const hasDeferredMegaCollections = deferredItems.length > 0;
      const deferredPlaceholders: Record<string, unknown> = {};
      if (hasDeferredMegaCollections) {
        for (const item of deferredItems) {
          deferredLoadingKeysRef.current.add(item.key);
          // Reuse cached local array for same branch while streaming fresh pages in background (never empty if cached)
          if (cachedLocal && Array.isArray((cachedLocal as any)[item.key])) {
            deferredPlaceholders[item.key] = (cachedLocal as any)[item.key];
          }
        }
      }

      const baseScaffold =
        targetBranchId === DEFAULT_BRANCH_ID
          ? getInitialDatabase()
          : createBlankBranchDatabase(
              (res.collections?.users as User[] | undefined) || db?.users,
              (res.collections?.roles as any) || db?.roles
            );
      const { db: merged, migrated } = sanitizeAndMergeDatabaseWithMeta({
        ...baseScaffold,
        ...deferredPlaceholders,
        ...res.collections,
      } as AppDatabase);

      lastSyncedDbRef.current = merged;
      latestDbRef.current = merged;
      collectionVersionsRef.current = res.versions || {};
      setDb(merged);
      // Mark core tables as hydratedFull=true immediately (res.versions omits unfinished deferred mega-collections)
      // so subsequent logins always use the fast delta path even if background mega-streaming was interrupted.
      void persistBranchDbAndMetaAtomically(
        targetBranchId,
        merged,
        res.versions || {},
        true
      );
      setShowLocalMigrationBanner(false);
      setPgSyncState('synced');
      setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));

      if (merged.periods && merged.periods.length > 0) {
        selectActivePeriod(resolveValidPeriodIdForBranch(merged, targetBranchId), targetBranchId);
      }

      if (hasDeferredMegaCollections) {
        // Stream mega-collections (e.g. salesTransactions, treasuryReceipts) safely in background while user works
        void startBackgroundDeferredHydration(deferredItems, 1);
      } else if (migrated && isAdminUser(user)) {
        // If legacy primary keys or period isolation were upgraded on load, persist back to PostgreSQL cleanly
        importDatabaseToPostgres(merged, 'legacy_simple_id_migration', targetBranchId)
          .then((migRes) => {
            if (migRes.ok && !isStaleHydration()) {
              if (migRes.versions) {
                collectionVersionsRef.current = migRes.versions;
                persistBranchSyncMeta(targetBranchId, migRes.versions, true);
              }
              lastSyncedDbRef.current = merged;
              feedback.info('کلیدهای داده‌های قدیمی بدون از دست رفتن اطلاعات به ساختار جدید بازسازی و همگام‌سازی شدند.');
            }
          })
          .catch(() => {});
      }

      const statsDetail = formatDbSummary(merged);
      options?.onStage?.('workspace', statsDetail, 96);
      return { ok: true, mode: hasDeferredMegaCollections ? 'partial' : 'full', statsDetail };
    } catch (err: any) {
      console.warn('Postgres hydration notice:', err);
      setPgSyncState(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error');
      return {
        ok: false,
        error: err?.message || 'خطا در برقراری ارتباط با پایگاه داده PostgreSQL.',
      };
    }
  };

  const flushDeltaToPostgres = async () => {
    const user = currentUserRef.current;
    const latest = latestDbRef.current;
    if (!user || !latest) return;

    if (isPgSyncInFlightRef.current) {
      pendingResyncRef.current = true;
      return;
    }

    const branchId = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    const baseline = lastSyncedDbRef.current;
    const changes: Record<string, unknown> = {};
    const recordPatches: Record<string, RecordPatchPayload> = {};
    const syncedSnapshots: Record<string, unknown> = {};
    const baseVersions: Record<string, number> = {};
    const noOpKeys: string[] = [];

    const keys = Object.keys(latest) as Array<keyof AppDatabase>;
    for (const k of keys) {
      const keyStr = String(k);
      if (CLIENT_ONLY_DB_KEYS.has(keyStr) || keyStr === 'users' || keyStr === 'roles') continue;
      // Never overwrite a mega-collection whose initial background hydration has not finished yet
      if (deferredLoadingKeysRef.current.has(keyStr)) continue;
      if (!canWriteCollection(user, keyStr)) continue;
      if (!baseline || latest[k] !== baseline[k]) {
        const nextVal = latest[k];
        const prevVal = baseline ? baseline[k] : undefined;

        if (baseline && isUniqueIdRecordArray(prevVal) && isUniqueIdRecordArray(nextVal)) {
          const prevMap = new Map<string, { item: Record<string, unknown>; idx: number }>();
          for (let i = 0; i < prevVal.length; i++) {
            const id = String(prevVal[i].id).trim();
            prevMap.set(id, { item: prevVal[i], idx: i });
          }

          const upserts: Array<{ id: string; sortOrder: number; data: Record<string, unknown> }> = [];
          for (let idx = 0; idx < nextVal.length; idx++) {
            const item = nextVal[idx];
            const id = String(item.id).trim();
            const prevEntry = prevMap.get(id);
            if (!prevEntry) {
              upserts.push({ id, sortOrder: idx, data: item });
            } else {
              prevMap.delete(id);
              if (prevEntry.item !== item && !areRecordsStructurallyEqual(prevEntry.item, item)) {
                upserts.push({ id, sortOrder: idx, data: item });
              }
            }
          }
          const deletes = Array.from(prevMap.keys());

          if (upserts.length === 0 && deletes.length === 0) {
            noOpKeys.push(keyStr);
            continue;
          }

          recordPatches[keyStr] = { upserts, deletes };
          syncedSnapshots[keyStr] = nextVal;
          if (collectionVersionsRef.current[keyStr]) {
            baseVersions[keyStr] = collectionVersionsRef.current[keyStr];
          }
        } else {
          changes[keyStr] = nextVal;
          syncedSnapshots[keyStr] = nextVal;
          if (collectionVersionsRef.current[keyStr]) {
            baseVersions[keyStr] = collectionVersionsRef.current[keyStr];
          }
        }
      }
    }

    // Advance baseline references for cloned-but-identical arrays so we don't re-diff them next tick
    if (noOpKeys.length > 0 && baseline) {
      const updatedBaseline: AppDatabase = { ...baseline };
      for (const nk of noOpKeys) {
        (updatedBaseline as any)[nk] = (latest as any)[nk];
      }
      lastSyncedDbRef.current = updatedBaseline;
    }

    const touchedKeys = Object.keys(syncedSnapshots);

    isPgSyncInFlightRef.current = true;
    try {
      // Persist any new local changes directly into the durable IndexedDB Outbox Queue FIRST
      if (touchedKeys.length > 0) {
        const queuedOutbox = await enqueueOfflineChanges(
          branchId,
          changes,
          recordPatches,
          baseVersions
        );
        setPendingOutboxCount(queuedOutbox.pendingCount);

        // Advance in-memory baseline since changes are now durably persisted in IDB outbox
        const nextBaseline: AppDatabase = { ...(lastSyncedDbRef.current || latest) };
        for (const k of touchedKeys) {
          (nextBaseline as any)[k] = syncedSnapshots[k];
        }
        lastSyncedDbRef.current = nextBaseline;
      }

      // Now attempt to flush the durable outbox to PostgreSQL (auto-merges concurrent/offline edits)
      const flushRes = await flushOfflineOutboxNow(branchId);

      // If server auto-merged concurrent changes from another user, pull their deltas immediately
      if (flushRes.ok && flushRes.mergedKeys.length > 0) {
        pendingRemotePullRef.current = true;
      }
    } finally {
      isPgSyncInFlightRef.current = false;
      if (activeBranchIdRef.current !== branchId) {
        pendingResyncRef.current = false;
        pendingRemotePullRef.current = false;
      } else if (pendingResyncRef.current) {
        pendingResyncRef.current = false;
        flushDeltaToPostgres();
      } else if (pendingRemotePullRef.current) {
        pendingRemotePullRef.current = false;
        pullRemoteDeltasNow();
      }
    }
  };

  const schedulePostgresDeltaSync = () => {
    if (pgSyncTimeoutRef.current) {
      clearTimeout(pgSyncTimeoutRef.current);
    }
    pgSyncTimeoutRef.current = setTimeout(() => {
      pgSyncTimeoutRef.current = null;
      flushDeltaToPostgres();
    }, 150);
  };

  // Prevent accidental tab close while a PostgreSQL sync is still pending/in-flight
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isPgSyncInFlightRef.current || pgSyncTimeoutRef.current !== null) {
        if (pgSyncTimeoutRef.current) {
          clearTimeout(pgSyncTimeoutRef.current);
          pgSyncTimeoutRef.current = null;
          flushDeltaToPostgres();
        }
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const handleRetryOfflineSyncNow = async () => {
    if (isRetryingOutbox) return;
    setIsRetryingOutbox(true);
    try {
      const targetBranch = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
      const status = await fetchPostgresStatus(targetBranch, { light: true });
      setServerStatus(status);
      if (status.mode === 'postgres' && status.connected) {
        const res = await flushOfflineOutboxNow(targetBranch);
        if (res.ok) {
          await pullRemoteDeltasNow();
          feedback.success('همگام‌سازی صف آفلاین با سرور با موفقیت انجام شد.');
        } else {
          feedback.warning('اتصال با سرور هنوز پایدار نیست؛ اطلاعات همچنان در صف آفلاین مرورگر محفوظ است.');
        }
      } else {
        feedback.warning('سرور در حال حاضر در دسترس نیست؛ تمام تغییرات شما در صف آفلاین ذخیره شده است.');
      }
    } finally {
      setIsRetryingOutbox(false);
    }
  };

  const handleDownloadEmergencyOutbox = async () => {
    const targetBranch = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    const downloaded = await downloadEmergencyOutboxJson(targetBranch);
    if (downloaded) {
      feedback.success('فایل پشتیبان اضطراری صف آفلاین (JSON) دانلود شد.');
    } else {
      feedback.info('تغییر ارسال‌نشده‌ای در صف آفلاین وجود ندارد.');
    }
  };

  const handleMigrateLocalToPostgres = async () => {
    const targetDb = latestDbRef.current || db;
    if (!targetDb) return;
    const targetBranch = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    try {
      const res = await importDatabaseToPostgres(targetDb, 'browser_local_migration', targetBranch);
      if (res.ok) {
        if (res.versions) {
          collectionVersionsRef.current = res.versions;
          persistBranchSyncMeta(targetBranch, res.versions, true);
        }
        await clearOfflineOutboxInIDB(targetBranch);
        setPendingOutboxCount(0);
        lastSyncedDbRef.current = targetDb;
        setShowLocalMigrationBanner(false);
        setPgSyncState('synced');
        setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
        const refreshed = await fetchPostgresStatus(targetBranch);
        setServerStatus(refreshed);
        feedback.success('تمامی داده‌های محلی با موفقیت به پایگاه داده مشترک PostgreSQL منتقل شدند.');
      } else {
        feedback.error(res.error || 'خطا در انتقال داده‌ها به PostgreSQL');
      }
    } catch (err: any) {
      feedback.error(`خطا در انتقال داده‌ها به PostgreSQL: ${err?.message || String(err)}`);
    }
  };

  const handleRefreshStatusAndPull = async () => {
    const targetBranch = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
    const status = await fetchPostgresStatus(targetBranch);
    setServerStatus(status);
    if (status.mode === 'postgres' && status.connected && currentUserRef.current) {
      const bRes = await fetchBranches();
      if (bRes.ok && bRes.branches.length > 0) {
        setBranches(bRes.branches);
      }
      await hydrateFromPostgres(currentUserRef.current, null, targetBranch, { forceFull: true });
    }
  };

  const handleQuickPostgresSyncClick = async () => {
    if (pgSyncState === 'syncing') return;
    setPgSyncState('syncing');
    try {
      await handleRefreshStatusAndPull();
      setPgSyncState('idle');
      setSyncNotice('اطلاعات پایگاه داده PostgreSQL با موفقیت بروزرسانی شد.');
      window.setTimeout(() => {
        setSyncNotice((prev) =>
          prev === 'اطلاعات پایگاه داده PostgreSQL با موفقیت بروزرسانی شد.' ? null : prev
        );
      }, 3500);
    } catch (err: any) {
      setPgSyncState('error');
      setSyncNotice(err?.message || 'خطا در بروزرسانی اطلاعات از PostgreSQL.');
    }
  };

  // Refresh full (non-light) server status when opening Database & Server dashboard so exact DB sizes display
  useEffect(() => {
    if (activeTab !== 'cloud_sync' || serverMode !== 'postgres' || !currentUser) return;
    let cancelled = false;
    fetchPostgresStatus(activeBranchIdRef.current).then((fullStatus) => {
      if (!cancelled && fullStatus.connected) {
        setServerStatus(fullStatus);
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTab, serverMode, currentUser?.id, activeBranchId]);

  const applyActiveBranchSelection = (branchId: string) => {
    const clean = String(branchId || '').trim() || DEFAULT_BRANCH_ID;
    activeBranchIdRef.current = clean;
    setActiveBranchIdState(clean);
    setActiveBranchId(clean);
    setSyncBranchId(clean);
  };

  const handleSwitchBranch = async (nextBranchId: string) => {
    const cleanTarget = String(nextBranchId || '').trim();
    if (!cleanTarget || cleanTarget === activeBranchIdRef.current || isSwitchingBranch) return;
    const user = currentUserRef.current;
    if (!user) return;
    if (!canAccessBranch(user, cleanTarget)) {
      feedback.warning('شما مجوز دسترسی به این شعبه را ندارید.');
      return;
    }

    setIsSwitchingBranch(true);
    try {
      // Cancel any pending background archive hydration for the outgoing branch
      if (bgArchiveTimerRef.current) {
        clearTimeout(bgArchiveTimerRef.current);
        bgArchiveTimerRef.current = null;
      }
      // Flush pending writes and wait for any in-flight sync of the outgoing branch before switching context
      if (pgSyncTimeoutRef.current) {
        clearTimeout(pgSyncTimeoutRef.current);
        pgSyncTimeoutRef.current = null;
        await flushDeltaToPostgres();
      }
      if (outboxFlushPromiseRef.current) {
        await outboxFlushPromiseRef.current.catch(() => {});
      }
      await flushBrowserDatabaseSaveNow();

      // Invalidate any stale in-flight hydration and clear previous branch refs before switching
      hydrationSeqRef.current += 1;
      applyActiveBranchSelection(cleanTarget);
      lastSyncedDbRef.current = null;
      latestDbRef.current = null;
      collectionVersionsRef.current = {};
      setShowLocalMigrationBanner(false);
      setSyncNotice(null);

      if (serverMode === 'postgres') {
        const status = await fetchPostgresStatus(cleanTarget, { light: true });
        setServerStatus(status);
        await hydrateFromPostgres(user, null, cleanTarget);
      } else {
        const [loadedBranchDb, branchOutbox] = await Promise.all([
          loadDatabaseAsync(cleanTarget),
          loadOfflineOutboxFromIDB(cleanTarget),
        ]);
        setPendingOutboxCount(countOutboxPendingOperations(branchOutbox));
        latestDbRef.current = loadedBranchDb;
        lastSyncedDbRef.current = loadedBranchDb;
        setDb(loadedBranchDb);
        if (loadedBranchDb.periods && loadedBranchDb.periods.length > 0) {
          selectActivePeriod(resolveValidPeriodIdForBranch(loadedBranchDb, cleanTarget), cleanTarget);
        }
      }

      const branchTitle = branches.find((b) => b.id === cleanTarget)?.name || cleanTarget;
      feedback.success(`شعبه فعال به «${branchTitle}» تغییر یافت.`);
    } catch (err: any) {
      feedback.error(`خطا در تغییر شعبه: ${err?.message || 'لطفاً مجدداً تلاش کنید.'}`);
    } finally {
      setIsSwitchingBranch(false);
    }
  };

  const buildInitialLoginLoadingSteps = (
    mode: 'postgres' | 'local',
    userFullName: string
  ): LoginDatabaseLoadingStep[] => {
    if (mode === 'postgres') {
      return [
        {
          id: 'auth',
          label: 'احراز هویت و تایید نشست امنیتی',
          detail: `ورود تایید شد (${userFullName})`,
          status: 'done',
        },
        {
          id: 'connect',
          label: 'اتصال به سرور پایگاه داده و بررسی شعبه',
          detail: 'در حال بررسی وضعیت سرور و شعب مجاز...',
          status: 'active',
        },
        {
          id: 'cache_outbox',
          label: 'بررسی حافظه محلی و صف تغییرات',
          status: 'pending',
        },
        {
          id: 'load_data',
          label: 'دریافت جداول کالاها، مشتریان و دوره مالی',
          status: 'pending',
        },
        {
          id: 'workspace',
          label: 'آماده‌سازی فضای کاری و داشبورد مدیریتی',
          status: 'pending',
        },
      ];
    }
    return [
      {
        id: 'auth',
        label: 'احراز هویت و تایید دسترسی کاربر',
        detail: `ورود تایید شد (${userFullName})`,
        status: 'done',
      },
      {
        id: 'connect',
        label: 'تنظیم نشست شعبه انتخاب‌شده',
        status: 'active',
      },
      {
        id: 'load_data',
        label: 'بارگذاری پایگاه داده محلی مرورگر',
        status: 'pending',
      },
      {
        id: 'workspace',
        label: 'آماده‌سازی فضای کاری و داشبورد مدیریتی',
        status: 'pending',
      },
    ];
  };

  const advanceLoadingSteps = (
    steps: LoginDatabaseLoadingStep[],
    activeStepId: string,
    detail?: string,
    markAsError = false
  ): LoginDatabaseLoadingStep[] => {
    const targetIdx = steps.findIndex((s) => s.id === activeStepId);
    if (targetIdx === -1) return steps;
    return steps.map((s, idx) => {
      if (idx < targetIdx) {
        return { ...s, status: 'done' };
      }
      if (idx === targetIdx) {
        return {
          ...s,
          status: markAsError ? 'error' : 'active',
          detail: detail !== undefined ? detail : s.detail,
        };
      }
      return { ...s, status: 'pending' };
    });
  };

  const handleLoginSuccess = async (
    user: User,
    chosenBranchId: string,
    authMode?: 'postgres' | 'local'
  ) => {
    manualLoginStartedRef.current = true;
    const targetBranch = chosenBranchId || DEFAULT_BRANCH_ID;
    const isPg = authMode === 'postgres' || serverStatus?.mode === 'postgres';
    const mode: 'postgres' | 'local' = isPg ? 'postgres' : 'local';
    const userFullName = user.fullName || user.name || user.username;
    let resolvedBranchName =
      branches.find((b) => b.id === targetBranch)?.name ||
      DEFAULT_BRANCHES.find((b) => b.id === targetBranch)?.name ||
      targetBranch;

    const enterWorkspace = () => {
      setMobileHasSelectedForm(false);
      setIsMobileMenuOpen(false);
      if (!canAccessTab(user, activeTab as SystemTabId)) {
        setActiveTab(getFirstAllowedTab(user));
      }
      setCurrentUser(user);
      setPostLoginLoading(null);
    };

    applyActiveBranchSelection(targetBranch);
    setPostLoginLoading({
      active: true,
      userFullName,
      userRole: user.role,
      branchName: resolvedBranchName,
      serverMode: mode,
      progress: 22,
      statusLine: isPg
        ? 'در حال برقراری ارتباط با سرور پایگاه داده...'
        : 'در حال آماده‌سازی حافظه محلی شعبه...',
      steps: buildInitialLoginLoadingSteps(mode, userFullName),
      error: null,
    });

    if (isPg) {
      try {
        const alreadyConnectedToBranch =
          serverStatus?.mode === 'postgres' &&
          serverStatus?.connected &&
          serverStatus?.branchId === targetBranch;
        const [status, bRes] = await Promise.all([
          alreadyConnectedToBranch
            ? Promise.resolve(serverStatus!)
            : fetchPostgresStatus(targetBranch, { light: true }),
          fetchBranches({ light: true }),
        ]);
        setServerStatus(status);
        if (status.mode === 'postgres' && !status.connected) {
          throw new Error(
            status.error || 'ارتباط با پایگاه داده PostgreSQL برقرار نیست. لطفاً چند لحظه بعد مجدداً تلاش کنید.'
          );
        }
        if (bRes.ok && bRes.branches.length > 0) {
          setBranches(bRes.branches);
          const matchedBranch = bRes.branches.find((b) => b.id === targetBranch);
          if (matchedBranch?.name) {
            resolvedBranchName = matchedBranch.name;
          }
        }

        setPostLoginLoading((prev) =>
          prev
            ? {
                ...prev,
                branchName: resolvedBranchName,
                progress: 42,
                statusLine: 'در حال بررسی حافظه محلی و همگام‌سازی پایگاه داده...',
                steps: advanceLoadingSteps(
                  prev.steps.map((s) =>
                    s.id === 'connect'
                      ? { ...s, status: 'done', detail: `اتصال به «${resolvedBranchName}» برقرار شد` }
                      : s
                  ),
                  'cache_outbox',
                  'بررسی نسخه‌های ذخیره‌شده و صف آفلاین...'
                ),
              }
            : prev
        );

        const warmFallbackDb =
          targetBranch === activeBranchIdRef.current ? latestDbRef.current : null;
        const hydrationRes = await hydrateFromPostgres(user, warmFallbackDb, targetBranch, {
          onStage: (stage, detail, progress) => {
            setPostLoginLoading((prev) =>
              prev
                ? {
                    ...prev,
                    progress: Math.max(prev.progress, progress ?? prev.progress),
                    statusLine: detail || prev.statusLine,
                    steps: advanceLoadingSteps(prev.steps, stage, detail),
                  }
                : prev
            );
          },
        });

        if (!hydrationRes.ok) {
          const canContinueOffline = Boolean(latestDbRef.current || db);
          setPostLoginLoading((prev) =>
            prev
              ? {
                  ...prev,
                  error:
                    hydrationRes.error ||
                    'ارتباط با پایگاه داده برقرار نشد. لطفاً مجدداً تلاش کنید.',
                  statusLine: 'بارگذاری پایگاه داده متوقف شد.',
                  canContinueOffline,
                  steps: advanceLoadingSteps(
                    prev.steps,
                    'load_data',
                    hydrationRes.error || 'خطا در دریافت داده‌های پایگاه داده',
                    true
                  ),
                  onRetry: () => {
                    void handleLoginSuccess(user, targetBranch);
                  },
                  onContinueOffline: canContinueOffline ? enterWorkspace : undefined,
                  onCancel: () => setPostLoginLoading(null),
                }
              : prev
          );
          return;
        }

        setPostLoginLoading((prev) =>
          prev
            ? {
                ...prev,
                progress: 100,
                statusLine: 'بارگذاری کامل شد. در حال ورود به داشبورد...',
                steps: prev.steps.map((s) => ({
                  ...s,
                  status: 'done',
                  detail:
                    s.id === 'workspace' && hydrationRes.statsDetail
                      ? hydrationRes.statsDetail
                      : s.detail,
                })),
              }
            : prev
        );
        enterWorkspace();
      } catch (err: any) {
        const canContinueOffline = Boolean(latestDbRef.current || db);
        const errMsg = err?.message || 'خطای غیرمنتظره هنگام بارگذاری پایگاه داده رخ داد.';
        setPostLoginLoading((prev) =>
          prev
            ? {
                ...prev,
                error: errMsg,
                statusLine: 'بارگذاری پایگاه داده متوقف شد.',
                canContinueOffline,
                steps: advanceLoadingSteps(prev.steps, 'connect', errMsg, true),
                onRetry: () => {
                  void handleLoginSuccess(user, targetBranch);
                },
                onContinueOffline: canContinueOffline ? enterWorkspace : undefined,
                onCancel: () => setPostLoginLoading(null),
              }
            : prev
        );
      }
      return;
    }

    // Local / IndexedDB mode loading progression
    try {
      setPostLoginLoading((prev) =>
        prev
          ? {
              ...prev,
              progress: 55,
              statusLine: `در حال خواندن اطلاعات شعبه «${resolvedBranchName}» از حافظه محلی...`,
              steps: advanceLoadingSteps(
                prev.steps.map((s) =>
                  s.id === 'connect' ? { ...s, status: 'done', detail: resolvedBranchName } : s
                ),
                'load_data',
                'بازیابی کالاها، مشتریان و اسناد دوره مالی...'
              ),
            }
          : prev
      );

      const loadedBranchDb = await loadDatabaseAsync(targetBranch);
      latestDbRef.current = loadedBranchDb;
      lastSyncedDbRef.current = loadedBranchDb;
      setDb(loadedBranchDb);
      if (loadedBranchDb.periods && loadedBranchDb.periods.length > 0) {
        selectActivePeriod(resolveValidPeriodIdForBranch(loadedBranchDb, targetBranch), targetBranch);
      }

      const summary = `${toPersianDigits(loadedBranchDb.products?.length || 0)} کالا · ${toPersianDigits(
        loadedBranchDb.customers?.length || 0
      )} مشتری · ${toPersianDigits(loadedBranchDb.periods?.length || 0)} دوره مالی`;

      setPostLoginLoading((prev) =>
        prev
          ? {
              ...prev,
              progress: 100,
              statusLine: 'بارگذاری کامل شد. در حال ورود به داشبورد...',
              steps: prev.steps.map((s) => ({
                ...s,
                status: 'done',
                detail: s.id === 'workspace' ? summary : s.detail,
              })),
            }
          : prev
      );
      await new Promise((resolve) => setTimeout(resolve, 320));
      enterWorkspace();
    } catch (err: any) {
      const errMsg = err?.message || 'خطا در خواندن پایگاه داده محلی.';
      setPostLoginLoading((prev) =>
        prev
          ? {
              ...prev,
              error: errMsg,
              statusLine: 'خطا در بارگذاری پایگاه داده محلی.',
              steps: advanceLoadingSteps(prev.steps, 'load_data', errMsg, true),
              onRetry: () => {
                void handleLoginSuccess(user, targetBranch);
              },
              onCancel: () => setPostLoginLoading(null),
            }
          : prev
      );
    }
  };

  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    if (window.innerWidth < 1024) {
      document.body.style.overflow = 'hidden';
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [isMobileMenuOpen]);

  // 1. Ultra-Fast Single-Roundtrip Boot (/api/boot first; never block LoginScreen or auth check on heavy IndexedDB load)
  useEffect(() => {
    let isMounted = true;

    const boot = async () => {
      const initialBranch = getActiveBranchId();
      activeBranchIdRef.current = initialBranch;
      setActiveBranchIdState(initialBranch);
      setSyncBranchId(initialBranch);

      // Fire single combined server boot probe & lightweight outbox check in parallel;
      // defer full IndexedDB read so LoginScreen / PostLoginLoading renders in <100ms!
      const bootBundlePromise = fetchBootBundle(initialBranch);
      const outboxPromise = loadOfflineOutboxFromIDB(initialBranch).catch(() => null);
      let localLoadStarted: Promise<AppDatabase> | null = null;
      const ensureLocalLoad = () => {
        if (!localLoadStarted) {
          localLoadStarted = loadDatabaseAsync(initialBranch).catch((err) => {
            console.warn('Fallback load on boot:', err);
            return loadDatabase(initialBranch);
          });
        }
        return localLoadStarted;
      };

      outboxPromise.then((existingOutbox) => {
        if (isMounted && existingOutbox) {
          setPendingOutboxCount(countOutboxPendingOperations(existingOutbox));
        }
      });

      try {
        let bootBundle = await bootBundlePromise;
        if (!isMounted || manualLoginStartedRef.current) return;

        // If server is configured for PostgreSQL (or client previously connected to PostgreSQL)
        // but DB is still starting up / briefly unreachable, retry once before reporting disconnect.
        if (bootBundle.status.mode === 'postgres' && !bootBundle.status.connected) {
          await new Promise((r) => setTimeout(r, 1_200));
          if (!isMounted || manualLoginStartedRef.current) return;
          bootBundle = await fetchBootBundle(initialBranch);
          if (!isMounted || manualLoginStartedRef.current) return;
        }

        const { status, publicUsers: pubUsers, publicBranches: pubBranches, user: activeSessionUser, branches: authBranches } = bootBundle;
        setServerStatus(status);

        if (status.mode === 'postgres' && status.connected) {
          setPublicUsers(pubUsers);
          if (pubBranches.length > 0) {
            setBranches(
              pubBranches.map((b) => ({
                id: b.id,
                slug: b.slug,
                name: b.name,
                dbName: b.isDefault ? (status.databaseName || 'gatan_erp') : `gatan_${b.slug.replace(/-/g, '_')}`,
                isDefault: b.isDefault,
                isActive: b.isActive,
                createdAt: '',
              }))
            );
          }

          if (!activeSessionUser) {
            // Show LoginScreen immediately without waiting for heavy IndexedDB deserialization;
            // warm local cache lazily in the background after login screen paints.
            setIsBootCheckingAuth(false);
            setTimeout(() => {
              if (!isMounted || manualLoginStartedRef.current) return;
              void ensureLocalLoad().then((warmDb) => {
                if (!isMounted || manualLoginStartedRef.current || latestDbRef.current) return;
                latestDbRef.current = warmDb;
                lastSyncedDbRef.current = warmDb;
                setDb(warmDb);
              });
            }, 300);
            return;
          }

          const availableList =
            authBranches.length > 0
              ? authBranches
              : pubBranches.length > 0
              ? pubBranches.map((b) => ({
                  id: b.id,
                  slug: b.slug,
                  name: b.name,
                  dbName: b.isDefault ? (status.databaseName || 'gatan_erp') : `gatan_${b.slug.replace(/-/g, '_')}`,
                  isDefault: b.isDefault,
                  isActive: b.isActive,
                  createdAt: '',
                }))
              : DEFAULT_BRANCHES;
          setBranches(availableList);

          const allowedForSession = getAllowedBranches(
            activeSessionUser,
            availableList.filter((b) => b.isActive !== false)
          );
          const resolvedBranchId = allowedForSession.some((b) => b.id === initialBranch)
            ? initialBranch
            : allowedForSession[0]?.id || DEFAULT_BRANCH_ID;
          if (resolvedBranchId !== initialBranch) {
            applyActiveBranchSelection(resolvedBranchId);
            void fetchPostgresStatus(resolvedBranchId, { light: true })
              .then((refreshedStatus) => {
                if (isMounted && !manualLoginStartedRef.current) {
                  setServerStatus(refreshedStatus);
                }
              })
              .catch(() => {});
          }

          const sessionUserFullName =
            activeSessionUser.fullName || activeSessionUser.name || activeSessionUser.username;
          const resolvedBranchTitle =
            availableList.find((b) => b.id === resolvedBranchId)?.name || resolvedBranchId;

          // Exit "در حال بررسی وضعیت سرور و نشست کاربری..." IMMEDIATELY and show progress UI
          setPostLoginLoading({
            active: true,
            userFullName: sessionUserFullName,
            userRole: activeSessionUser.role,
            branchName: resolvedBranchTitle,
            serverMode: 'postgres',
            progress: 40,
            statusLine: 'بازیابی نشست فعال و همگام‌سازی داده‌ها...',
            steps: advanceLoadingSteps(
              buildInitialLoginLoadingSteps('postgres', sessionUserFullName).map((s) =>
                s.id === 'connect'
                  ? { ...s, status: 'done', detail: `اتصال به «${resolvedBranchTitle}» برقرار شد` }
                  : s
              ),
              'cache_outbox',
              'بررسی حافظه محلی و صف تغییرات...'
            ),
            error: null,
          });
          setIsBootCheckingAuth(false);

          const hydrationRes = await hydrateFromPostgres(
            activeSessionUser,
            null,
            resolvedBranchId,
            {
              onStage: (stage, detail, progress) => {
                if (!isMounted || manualLoginStartedRef.current) return;
                setPostLoginLoading((prev) =>
                  prev
                    ? {
                        ...prev,
                        progress: Math.max(prev.progress, progress ?? prev.progress),
                        statusLine: detail || prev.statusLine,
                        steps: advanceLoadingSteps(prev.steps, stage, detail),
                      }
                    : prev
                );
              },
            }
          );
          if (!isMounted || manualLoginStartedRef.current) return;

          if (!hydrationRes.ok) {
            if (hydrationRes.status === 401) {
              setPostLoginLoading(null);
              return;
            }
            const verifiedMeta = await loadBranchSyncMetaFromIDB(resolvedBranchId).catch(() => null);
            const fallbackLocal = latestDbRef.current || (await ensureLocalLoad().catch(() => null));
            const canContinueOffline =
              Boolean(fallbackLocal) &&
              Boolean(verifiedMeta?.hydratedFull) &&
              verifiedMeta?.cacheVersion === BRANCH_SYNC_META_CACHE_VERSION;
            const errMsg =
              hydrationRes.error ||
              'بارگذاری داده‌ها از پایگاه داده PostgreSQL با خطا مواجه شد. لطفاً مجدداً تلاش کنید.';
            setPostLoginLoading((prev) =>
              prev
                ? {
                    ...prev,
                    error: errMsg,
                    statusLine: 'بارگذاری پایگاه داده متوقف شد.',
                    canContinueOffline,
                    steps: advanceLoadingSteps(prev.steps, 'load_data', errMsg, true),
                    onRetry: () => {
                      void handleLoginSuccess(activeSessionUser, resolvedBranchId);
                    },
                    onContinueOffline: canContinueOffline
                      ? () => {
                          if (fallbackLocal && !latestDbRef.current) {
                            latestDbRef.current = fallbackLocal;
                            lastSyncedDbRef.current = fallbackLocal;
                            setDb(fallbackLocal);
                          }
                          if (!canAccessTab(activeSessionUser, activeTab as SystemTabId)) {
                            setActiveTab(getFirstAllowedTab(activeSessionUser));
                          }
                          setCurrentUser(activeSessionUser);
                          setPgSyncState('offline');
                          setPostLoginLoading(null);
                        }
                      : undefined,
                    onCancel: () => setPostLoginLoading(null),
                  }
                : prev
            );
            return;
          }

          setPostLoginLoading((prev) =>
            prev
              ? {
                  ...prev,
                  progress: 100,
                  statusLine: 'پایگاه داده آماده شد. در حال ورود به داشبورد...',
                  steps: prev.steps.map((s) => ({
                    ...s,
                    status: 'done',
                    detail:
                      s.id === 'workspace' && hydrationRes.statsDetail
                        ? hydrationRes.statsDetail
                        : s.detail,
                  })),
                }
              : prev
          );
          if (!isMounted || manualLoginStartedRef.current) return;

          if (!canAccessTab(activeSessionUser, activeTab as SystemTabId)) {
            setActiveTab(getFirstAllowedTab(activeSessionUser));
          }
          setCurrentUser(activeSessionUser);
          setPostLoginLoading(null);
        } else if (status.mode === 'postgres' && !status.connected) {
          // PostgreSQL IS configured (not a local-only deployment), but currently unreachable.
          // NEVER silently drop the user into offline local storage; show explicit recovery & retry.
          const cachedUser = activeSessionUser || getCachedAuthUser();
          const errMsg =
            status.error || 'ارتباط با پایگاه داده PostgreSQL برقرار نشد. لطفاً وضعیت سرور و دیتابیس را بررسی کنید.';
          if (cachedUser) {
            const [verifiedMeta, fallbackLocal] = await Promise.all([
              loadBranchSyncMetaFromIDB(initialBranch).catch(() => null),
              ensureLocalLoad().catch(() => null),
            ]);
            if (!isMounted || manualLoginStartedRef.current) return;
            const canContinueOffline =
              Boolean(fallbackLocal) &&
              Boolean(verifiedMeta?.hydratedFull) &&
              verifiedMeta?.cacheVersion === BRANCH_SYNC_META_CACHE_VERSION;
            const cachedName = cachedUser.fullName || cachedUser.name || cachedUser.username;
            setPostLoginLoading({
              active: true,
              userFullName: cachedName,
              userRole: cachedUser.role,
              branchName: initialBranch,
              serverMode: 'postgres',
              progress: 25,
              statusLine: 'ارتباط با پایگاه داده PostgreSQL برقرار نشد.',
              steps: advanceLoadingSteps(
                buildInitialLoginLoadingSteps('postgres', cachedName),
                'connect',
                errMsg,
                true
              ),
              error: errMsg,
              canContinueOffline,
              onRetry: retryBootConnection,
              onContinueOffline: canContinueOffline
                ? () => {
                    if (fallbackLocal) {
                      latestDbRef.current = fallbackLocal;
                      lastSyncedDbRef.current = fallbackLocal;
                      setDb(fallbackLocal);
                      if (fallbackLocal.periods && fallbackLocal.periods.length > 0) {
                        selectActivePeriod(resolveValidPeriodIdForBranch(fallbackLocal, initialBranch), initialBranch);
                      }
                    }
                    setBranches(getLocalBranches());
                    if (!canAccessTab(cachedUser, activeTab as SystemTabId)) {
                      setActiveTab(getFirstAllowedTab(cachedUser));
                    }
                    setCurrentUser(cachedUser);
                    setPgSyncState('offline');
                    setPostLoginLoading(null);
                  }
                : undefined,
              onCancel: () => setPostLoginLoading(null),
            });
          }
        } else {
          // Local / Offline-only mode (server confirmed PostgreSQL is not configured)
          const loadedLocal = await ensureLocalLoad();
          if (!isMounted || manualLoginStartedRef.current) return;
          latestDbRef.current = loadedLocal;
          lastSyncedDbRef.current = loadedLocal;
          setDb(loadedLocal);
          if (loadedLocal && loadedLocal.periods && loadedLocal.periods.length > 0) {
            selectActivePeriod(resolveValidPeriodIdForBranch(loadedLocal, initialBranch), initialBranch);
          }

          setBranches(getLocalBranches());
          const cachedUser = activeSessionUser || getCachedAuthUser();
          if (cachedUser) {
            setCurrentUser(cachedUser);
            if (!canAccessTab(cachedUser, activeTab as SystemTabId)) {
              setActiveTab(getFirstAllowedTab(cachedUser));
            }
            setPgSyncState('offline');
          }
        }
      } finally {
        if (isMounted) {
          setIsBootCheckingAuth(false);
        }
      }
    };

    boot();

    return () => {
      isMounted = false;
      if (bgArchiveTimerRef.current) {
        clearTimeout(bgArchiveTimerRef.current);
        bgArchiveTimerRef.current = null;
      }
    };
  }, [bootRetrySeq]);

  // 1b. Real-Time SSE Push + Instant Focus/Online Sync + Auto-Retry Outbox
  useEffect(() => {
    if (!currentUser) return;

    const handleRealtimeEvent = (evt: DbRealtimeEventMessage) => {
      if (evt.branchId && evt.branchId !== activeBranchIdRef.current && evt.type !== 'roles_update') {
        return;
      }
      if (evt.type === 'db_update') {
        const incomingVersions = evt.versions || {};
        const hasNewer = Object.entries(incomingVersions).some(
          ([k, ver]) => !CLIENT_ONLY_DB_KEYS.has(k) && ver > (collectionVersionsRef.current[k] || 0)
        );
        if (hasNewer || (evt.actorUsername && evt.actorUsername !== currentUser.username)) {
          pullRemoteDeltasNow();
        }
      } else if (evt.type === 'db_full_reload') {
        hydrateFromPostgres(currentUser, null, activeBranchIdRef.current, { forceFull: true });
      } else if (evt.type === 'roles_update') {
        // Refresh current user's live role/sub-menu permissions immediately
        fetchCurrentUser().then((updatedUser) => {
          if (updatedUser) {
            setCurrentUser(updatedUser);
            if (!canAccessTab(updatedUser, activeTab as SystemTabId)) {
              setActiveTab(getFirstAllowedTab(updatedUser));
            }
          }
        }).catch(() => {});
      } else if (evt.type === 'online_order_created' || evt.type === 'online_order_updated') {
        setOnlineStoreRefreshTick((t) => t + 1);
        if (evt.type === 'online_order_created' && canAccessTab(currentUser, 'online_store')) {
          feedback.info(
            evt.orderCode
              ? `سفارش آنلاین جدید ثبت شد (کد: ${evt.orderCode})`
              : 'سفارش آنلاین جدید در فروشگاه ثبت شد.'
          );
        }
      }
    };

    let unsubscribeSse: (() => void) | null = null;
    if (serverMode === 'postgres') {
      unsubscribeSse = subscribeToDatabaseEvents(handleRealtimeEvent, setSseConnected, activeBranchId);
    } else {
      setSseConnected(false);
    }

    const onVisibilityOrFocus = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      if (serverMode === 'postgres') {
        flushDeltaToPostgres().then(() => pullRemoteDeltasNow()).catch(() => {});
      }
    };

    const onBrowserOnline = async () => {
      const targetBranch = activeBranchIdRef.current || DEFAULT_BRANCH_ID;
      const status = await fetchPostgresStatus(targetBranch, { light: true });
      setServerStatus(status);
      if (status.mode === 'postgres' && status.connected) {
        const res = await flushOfflineOutboxNow(targetBranch);
        if (res.flushed) {
          feedback.success('اتصال برقرار شد و تغییرات صف آفلاین با موفقیت ثبت گردید.');
        }
        await pullRemoteDeltasNow();
      }
    };

    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('online', onBrowserOnline);

    // Light safety-net polling (45s when SSE live, 8s when SSE disconnected) + offline outbox auto-retry
    const pollMs = serverMode === 'postgres' ? (sseConnected ? 45_000 : 8_000) : 12_000;
    const intervalId = setInterval(async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (serverMode !== 'postgres') {
        // Probe if PostgreSQL server has recovered from an outage
        const outbox = await loadOfflineOutboxFromIDB(activeBranchIdRef.current);
        const hasPending = countOutboxPendingOperations(outbox) > 0;
        if (hasPending || getCachedAuthUser()) {
          const status = await fetchPostgresStatus(activeBranchIdRef.current, { light: true });
          if (status.mode === 'postgres' && status.connected) {
            setServerStatus(status);
            await flushOfflineOutboxNow(activeBranchIdRef.current);
            await pullRemoteDeltasNow();
          }
        }
        return;
      }

      if (pendingOutboxCount > 0 && !isPgSyncInFlightRef.current) {
        await flushOfflineOutboxNow(activeBranchIdRef.current);
      }
      if (!isPgSyncInFlightRef.current && !pgSyncTimeoutRef.current) {
        await pullRemoteDeltasNow();
      }
    }, pollMs);

    return () => {
      unsubscribeSse?.();
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('online', onBrowserOnline);
      clearInterval(intervalId);
    };
  }, [serverMode, currentUser?.id, activeBranchId, sseConnected, pendingOutboxCount]);

  // Update central state and save to local storage + durable outbox + schedule PostgreSQL delta sync
  const handleUpdateDatabase = (updatedDb: AppDatabase) => {
    const sanitized = sanitizeChangedCollections(latestDbRef.current, updatedDb);
    latestDbRef.current = sanitized;
    setDb(sanitized);
    saveDatabase(sanitized, {
      skipLocalStorage: serverMode === 'postgres',
      branchId: activeBranchIdRef.current,
    });

    if (currentUserRef.current && (serverMode === 'postgres' || Boolean(getCachedAuthUser()))) {
      schedulePostgresDeltaSync();
    }

    // If online and configured with a web app URL, auto-sync to Sheets
    const isWebHookUrl = Boolean(
      updatedDb.googleSheetsUrl &&
      (updatedDb.googleSheetsUrl.startsWith('https://script.google.com/') ||
      (updatedDb.googleSheetsUrl.startsWith('https://') && updatedDb.googleSheetsUrl.includes('/exec')))
    );

    if (isOnline && isWebHookUrl) {
      setGoogleSheetsSyncStatus('pending');
      syncWithGoogleSheets(updatedDb)
        .then(success => {
          setGoogleSheetsSyncStatus(success ? 'synced' : 'failed');
        })
        .catch(() => {
          setGoogleSheetsSyncStatus('failed');
        });
    } else if (isWebHookUrl) {
      setGoogleSheetsSyncStatus('pending'); // queue changes for offline sync
    }
  };

  // 2. Offline Mode toggle & auto sync resolver
  const handleToggleOnlineStatus = () => {
    const nextStatus = !isOnline;
    setIsOnline(nextStatus);

    const isWebHookUrl = Boolean(
      db?.googleSheetsUrl &&
      (db.googleSheetsUrl.startsWith('https://script.google.com/') ||
      (db.googleSheetsUrl.startsWith('https://') && db.googleSheetsUrl.includes('/exec')))
    );

    if (nextStatus && db && isWebHookUrl) {
      // User switched back online, trigger auto sync of cached logs!
      setGoogleSheetsSyncStatus('pending');
      syncWithGoogleSheets(db)
        .then(success => {
          setGoogleSheetsSyncStatus(success ? 'synced' : 'failed');
        })
        .catch(() => {
          setGoogleSheetsSyncStatus('failed');
        });
    }
  };

  // 3. Backup and Restore (JSON Daily Backup & Excel Backup) Section 1-b

  const handleRestoreFullDatabase = async (
    restoredDb: AppDatabase,
    sourceLabel: string
  ): Promise<boolean> => {
    if (!isAdminUser(currentUser)) {
      feedback.warning('فقط مدیر ارشد مجاز به بازیابی کامل پایگاه داده است.');
      return false;
    }

    const sanitized = sanitizeAndMergeDatabase(restoredDb);
    latestDbRef.current = sanitized;
    setDb(sanitized);
    saveDatabase(sanitized, { branchId: activeBranchIdRef.current });

    if (serverMode === 'postgres') {
      try {
        const pgRes = await importDatabaseToPostgres(sanitized, sourceLabel);
        if (!pgRes.ok) {
          feedback.error(
            `فایل پشتیبان خوانده شد، اما ذخیره در PostgreSQL با خطا مواجه شد: ${
              pgRes.error || 'خطای نامشخص سرور'
            }`
          );
          return false;
        }
        if (pgRes.versions) collectionVersionsRef.current = pgRes.versions;
        lastSyncedDbRef.current = sanitized;
        setShowLocalMigrationBanner(false);
        setPgSyncState('synced');
        setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
        fetchPostgresStatus().then(setServerStatus).catch(() => {});
      } catch (pgErr: any) {
        feedback.error(
          `ارسال داده‌های بازیابی‌شده به PostgreSQL با خطا مواجه شد: ${
            pgErr?.message || String(pgErr)
          }`
        );
        return false;
      }
    }

    if (sanitized.periods.length > 0) {
      const matched = sanitized.periods.find((p) => p.id === activePeriodId) || sanitized.periods[0];
      selectActivePeriod(matched.id, activeBranchIdRef.current);
    }
    setBackupRevision((prev) => prev + 1);
    return true;
  };

  const handleExportExcelBackup = async () => {
    if (!db) return;
    try {
      const { exportDatabaseToExcel } = await import('./utils/excelService');
      const meta = exportDatabaseToExcel(db);
      const sheetCount = meta?.sheetCount ? ` (${meta.sheetCount.toLocaleString('fa-IR')} ورقه)` : '';
      feedback.success(`فایل پشتیبان کامل اکسل با موفقیت دانلود شد${sheetCount}.`);
    } catch (e: any) {
      feedback.error(`خطا در خروجی گرفتن اکسل: ${e?.message || String(e)}`);
    }
  };

  const handleImportExcelBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !db) return;
    if (!isAdminUser(currentUser)) {
      feedback.warning('فقط مدیر ارشد مجاز به بازیابی کامل فایل اکسل است.');
      return;
    }

    askConfirm(
      'بازیابی کل اطلاعات از فایل اکسل (Excel)',
      'هشدار حساس: بارگذاری فایل اکسل تمامی داده‌های فعلی شما را بازنویسی و اطلاعات داخل ورقه‌های اکسل بارگذاری شده را جایگزین خواهد کرد. مایل به نهایی‌سازی هستید؟',
      () => {
        setExcelRestoreProgress({
          title: 'در حال بازیابی دیتابیس از فایل اکسل',
          stage: 'خواندن فایل اکسل از سیستم...',
          percent: 15,
          detail: file.name,
        });
        const reader = new FileReader();
        reader.onerror = () => {
          setExcelRestoreProgress(null);
          feedback.error('خطا در خواندن فایل از سیستم. لطفا مجدداً فایل را انتخاب نمایید.');
        };
        reader.onload = async (event) => {
          try {
            const buffer = event.target?.result as ArrayBuffer;
            if (!buffer) {
              feedback.error('محتوای فایل اکسل خالی یا غیرقابل خواندن است.');
              return;
            }

            setExcelRestoreProgress({
              title: 'در حال بازیابی دیتابیس از فایل اکسل',
              stage: 'تحلیل شیت‌ها و اعتبارسنجی رکوردهای اکسل...',
              percent: 42,
              detail: file.name,
            });
            // Yield a brief frame so the loading overlay renders before synchronous XLSX parsing
            await new Promise((r) => setTimeout(r, 50));

            let sanitized: AppDatabase;
            try {
              const { importExcelToDatabase } = await import('./utils/excelService');
              const restoredDb = importExcelToDatabase(buffer, db);
              sanitized = sanitizeAndMergeDatabase(restoredDb);
            } catch (excelErr: any) {
              console.error('Error parsing Excel backup:', excelErr);
              const detail = excelErr?.message ? ` — ${excelErr.message}` : '';
              feedback.error(
                `خطا در ساختار فایل اکسل وارد شده. لطفا فایل پشتیبان معتبر انتخاب کنید${detail}`
              );
              return;
            }

            setExcelRestoreProgress({
              title: 'در حال بازیابی دیتابیس از فایل اکسل',
              stage: 'ذخیره‌سازی اطلاعات در حافظه محلی...',
              percent: 65,
            });
            latestDbRef.current = sanitized;
            setDb(sanitized);
            saveDatabase(sanitized, { branchId: activeBranchIdRef.current });

            if (serverMode === 'postgres') {
              setExcelRestoreProgress({
                title: 'در حال بازیابی دیتابیس از فایل اکسل',
                stage: 'ارسال و همگام‌سازی کامل با سرور PostgreSQL...',
                percent: 82,
              });
              try {
                const pgRes = await importDatabaseToPostgres(sanitized, 'excel_full_restore');
                if (!pgRes.ok) {
                  feedback.error(
                    `فایل اکسل خوانده شد، اما ذخیره در PostgreSQL با خطا مواجه شد: ${
                      pgRes.error || 'خطای نامشخص سرور'
                    }`
                  );
                  return;
                }
                if (pgRes.versions) {
                  collectionVersionsRef.current = pgRes.versions;
                  persistBranchSyncMeta(activeBranchIdRef.current, pgRes.versions, true);
                }
                await clearOfflineOutboxInIDB(activeBranchIdRef.current);
                lastSyncedDbRef.current = sanitized;
                setShowLocalMigrationBanner(false);
                setPgSyncState('synced');
                setLastPgSyncTime(new Date().toLocaleTimeString('fa-IR'));
                fetchPostgresStatus().then(setServerStatus).catch(() => {});
              } catch (pgErr: any) {
                console.error('Error syncing Excel backup to Postgres:', pgErr);
                feedback.error(
                  `فایل اکسل خوانده شد، اما ارسال به سرور PostgreSQL با خطا مواجه شد: ${
                    pgErr?.message || String(pgErr)
                  }`
                );
                return;
              }
            }

            setExcelRestoreProgress({
              title: 'در حال بازیابی دیتابیس از فایل اکسل',
              stage: 'تکمیل بازیابی و آماده‌سازی دوره مالی...',
              percent: 100,
            });

            // Switch to a valid period
            if (sanitized.periods.length > 0) {
              const matched = sanitized.periods.find(p => p.id === activePeriodId) || sanitized.periods[0];
              selectActivePeriod(matched.id, activeBranchIdRef.current);
            }

            const treasuryTotal =
              (sanitized.treasuryReceipts?.length || 0) +
              (sanitized.treasuryPayments?.length || 0) +
              (sanitized.bankAccounts?.length || 0);
            const summaryParts = [
              `${(sanitized.items?.length || 0).toLocaleString('fa-IR')} کالا`,
              `${(sanitized.products?.length || 0).toLocaleString('fa-IR')} محصول`,
              `${(sanitized.customers?.length || 0).toLocaleString('fa-IR')} مشتری`,
              `${(sanitized.personnel?.length || 0).toLocaleString('fa-IR')} پرسنل`,
              treasuryTotal > 0 ? `${treasuryTotal.toLocaleString('fa-IR')} رکورد خزانه` : '',
            ].filter(Boolean);

            feedback.success(`کل دیتابیس با موفقیت از فایل اکسل بازیابی شد (${summaryParts.join(' · ')}).`);
            setShowBackupPanel(false);
          } finally {
            setExcelRestoreProgress(null);
          }
        };
        reader.readAsArrayBuffer(file);
      }
    );
  };

  const handleExportDibalExcelBackup = async () => {
    if (!db) return;
    try {
      const { exportDibalDataToExcel } = await import('./utils/excelService');
      exportDibalDataToExcel(db);
      feedback.success('فایل پشتیبان اکسل ترازوی دیبال با موفقیت دانلود شد.');
    } catch (e: any) {
      feedback.error(`خطا در خروجی گرفتن اکسل ترازو دیبال: ${e?.message || String(e)}`);
    }
  };

  const handleImportDibalExcelBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !db) return;

    askConfirm(
      'بازیابی اطلاعات مدیریت ترازو دیبال M-525 از فایل اکسل',
      'آیا از بارگذاری فایل اکسل و به‌روزرسانی تنظیمات ترازو، جدول کالاها (PLU)، کلیدهای مستقیم کیپد و قبوض ترازو دیبال اطمینان دارید؟',
      () => {
        setExcelRestoreProgress({
          title: 'در حال بازیابی اطلاعات ترازوی دیبال از اکسل',
          stage: 'خواندن فایل اکسل ترازو...',
          percent: 20,
          detail: file.name,
        });
        const reader = new FileReader();
        reader.onerror = () => {
          setExcelRestoreProgress(null);
          feedback.error('خطا در خواندن فایل اکسل ترازو دیبال.');
        };
        reader.onload = async (event) => {
          try {
            const buffer = event.target?.result as ArrayBuffer;
            if (!buffer) return;

            setExcelRestoreProgress({
              title: 'در حال بازیابی اطلاعات ترازوی دیبال از اکسل',
              stage: 'تحلیل کدهای PLU و کلیدهای ترازو...',
              percent: 55,
              detail: file.name,
            });
            await new Promise((r) => setTimeout(r, 50));

            const { importDibalDataFromExcel } = await import('./utils/excelService');
            const restoredDb = importDibalDataFromExcel(buffer, db);
            setExcelRestoreProgress({
              title: 'در حال بازیابی اطلاعات ترازوی دیبال از اکسل',
              stage: 'ذخیره و همگام‌سازی اطلاعات ترازو...',
              percent: 90,
            });
            handleUpdateDatabase(restoredDb);
            feedback.success('اطلاعات فرم مدیریت ترازو دیبال M-525 با موفقیت از فایل اکسل بازیابی گردید.');
          } catch (err) {
            console.error('Error importing Dibal Excel:', err);
            feedback.error('خطا در ساختار ورقه اکسل ترازو دیبال.');
          } finally {
            setExcelRestoreProgress(null);
          }
        };
        reader.readAsArrayBuffer(file);
      }
    );
  };

  const handlePurgeAllDatabase = () => {
    if (!isAdminUser(currentUser)) {
      feedback.warning('فقط مدیر ارشد مجاز به بازنشانی کل دیتابیس است.');
      return;
    }
    askConfirm(
      'هشدار امنیتی بسیار مهم!',
      'آیا از بازنشانی کلی و پاک‌سازی کامل کل سیستم دیتابیس اطمینان صد در صد دارید؟ تمام کالاها، تامین‌کنندگان، فاکتورها، شمارش‌ها و مبالغ در تمام ادوار باطل شده و به حالت خام اولیه برمی‌گردند.',
      () => {
        askConfirm(
          'تایید نهایی فرآیند بازنشانی',
          'این کار تمام اطلاعات را مواجه با حذف دائمی می‌کند. آیا فرآیند بازنشانی دیتابیس آغاز شود؟ آی‌پی شما و مهر زمانی ثبت خواهد شد.',
          async () => {
            const freshDb =
              activeBranchIdRef.current === DEFAULT_BRANCH_ID
                ? getInitialDatabase()
                : createBlankBranchDatabase(db?.users, db?.roles);
            latestDbRef.current = freshDb;
            setDb(freshDb);
            saveDatabase(freshDb, { branchId: activeBranchIdRef.current });
            if (serverMode === 'postgres') {
              const pgRes = await importDatabaseToPostgres(freshDb, 'factory_reset');
              if (pgRes.versions) collectionVersionsRef.current = pgRes.versions;
              lastSyncedDbRef.current = freshDb;
            }
            feedback.success('کل بانک اطلاعاتی نرم‌افزار گاتان با موفقیت کاملاً فرمت و بازنشانی گردید.');
            setShowBackupPanel(false);
            if (freshDb.periods[0]) {
              selectActivePeriod(freshDb.periods[0].id, activeBranchIdRef.current);
            }
          }
        );
      }
    );
  };

  // 4. Time Periods Manager — 100% Isolated Blank Periods
  const handleCreatePeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!db || !newPeriodName.trim()) return;

    const { updatedDb, period: newPeriod } = createBlankPeriod(db, {
      name: newPeriodName.trim(),
      startDate: toEnglishDigits(newPeriodStartDate).trim() || '1405/01/01',
      endDate: toEnglishDigits(newPeriodEndDate).trim() || '1405/12/29',
    });

    handleUpdateDatabase(updatedDb);
    setNewPeriodName('');
    selectActivePeriod(newPeriod.id, activeBranchIdRef.current);
    setShowPeriodManager(false);
    feedback.success(
      `دوره مالی «${newPeriod.name}» با شناسه ${newPeriod.id} به‌صورت کاملاً مستقل و خالی ایجاد شد. در صورت نیاز می‌توانید از بخش «کپی کامل دوره به دوره» یا دکمه «کپی از دوره» در هر بخش استفاده کنید.`
    );
  };

  const handleOpenFullPeriodCopy = (preferredSourceId?: string) => {
    if (!db) return;
    if ((db.periods || []).length < 2) {
      feedback.warning('برای کپی اطلاعات بین دوره‌ها، ابتدا حداقل دو دوره مالی تعریف کنید.');
      return;
    }
    const srcId = preferredSourceId || activePeriodId || db.periods[0]?.id || '';
    const otherPeriod = db.periods.find((p) => p.id !== srcId);
    setEditingPeriod(null);
    setFullCopySourcePeriodId(srcId);
    setFullCopyTargetPeriodId(otherPeriod?.id || '');
    setFullCopyScope('all');
    setFullCopyMode('replace');
    setFullCopyConfirmText('');
    setFullCopyResultMsg(null);
    setShowFullCopyPanel(true);
  };

  const handleExecuteFullPeriodCopy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!db) return;
    if (!fullCopySourcePeriodId || !fullCopyTargetPeriodId) {
      feedback.warning('لطفاً دوره مبدأ و دوره مقصد را انتخاب نمایید.');
      return;
    }
    if (fullCopySourcePeriodId === fullCopyTargetPeriodId) {
      feedback.warning('دوره مبدأ و دوره مقصد نمی‌توانند یکسان باشند.');
      return;
    }

    const srcPeriod = db.periods.find((p) => p.id === fullCopySourcePeriodId);
    const tgtPeriod = db.periods.find((p) => p.id === fullCopyTargetPeriodId);
    const srcName = srcPeriod?.name || fullCopySourcePeriodId;
    const tgtName = tgtPeriod?.name || fullCopyTargetPeriodId;

    const srcSummary = getPeriodRecordSummary(db, fullCopySourcePeriodId);
    const relevantSrcCount =
      fullCopyScope === 'all' ? srcSummary.totalRecords : srcSummary.masterRecords;
    if (relevantSrcCount === 0) {
      feedback.warning(`در دوره مبدأ «${srcName}» رکوردی در دامنه انتخاب‌شده برای کپی یافت نشد.`);
      return;
    }

    const tgtSummary = getPeriodRecordSummary(db, fullCopyTargetPeriodId);
    const needsOverwriteConfirm = fullCopyMode === 'replace' && tgtSummary.totalRecords > 0;
    if (needsOverwriteConfirm && fullCopyConfirmText.trim() !== 'کپی کامل') {
      feedback.warning('به دلیل وجود داده در دوره مقصد و انتخاب حالت جایگزینی کامل، لطفاً عبارت «کپی کامل» را جهت تأیید وارد نمایید.');
      return;
    }

    const res = executeFullPeriodCopy(db, {
      sourcePeriodId: fullCopySourcePeriodId,
      targetPeriodId: fullCopyTargetPeriodId,
      scope: fullCopyScope,
      mode: fullCopyMode,
    });

    handleUpdateDatabase(res.updatedDb);
    setFullCopyConfirmText('');
    setFullCopyResultMsg({
      sourceName: srcName,
      targetId: fullCopyTargetPeriodId,
      targetName: tgtName,
      totalCopied: res.totalCopiedCount,
      totalSkipped: res.totalSkippedCount,
      sectionsCount: res.sectionsCopiedCount,
      breakdown: res.sectionBreakdown,
    });

    const scopeLabel =
      fullCopyScope === 'all' ? 'کل اطلاعات دوره' : 'اطلاعات پایه و تنظیمات دوره';
    const modeLabel = fullCopyMode === 'replace' ? 'جایگزینی کامل' : 'ادغام موارد جدید';
    feedback.success(
      `عملیات کپی ${scopeLabel} (${modeLabel}) از «${srcName}» به «${tgtName}» با موفقیت انجام شد: ${toPersianDigits(
        res.totalCopiedCount
      )} رکورد در ${toPersianDigits(res.sectionsCopiedCount)} بخش کپی شد${
        res.totalSkippedCount > 0 ? ` (${toPersianDigits(res.totalSkippedCount)} مورد تکراری رد شد)` : ''
      }.`
    );
  };

  const handleOpenCleanupModal = (p: Period) => {
    if (!db) return;
    if (db.periods.length <= 1) {
      feedback.warning('حداقل وجود یک دوره مالی الزامی است. نمی‌توانید تنها دوره موجود را حذف کنید.');
      return;
    }
    setCleanupTargetPeriod(p);
    setCleanupConfirmInput('');
  };

  const handleExecuteSmartCleanup = async () => {
    if (!db || !cleanupTargetPeriod) return;
    if (cleanupConfirmInput.trim() !== 'حذف دوره' && cleanupConfirmInput.trim() !== 'پاکسازی دوره') {
      feedback.warning('لطفاً جهت تایید نهایی عبارت «حذف دوره» را وارد نمایید.');
      return;
    }

    const targetPeriodId = cleanupTargetPeriod.id;
    const pName = cleanupTargetPeriod.name;
    let serverRemoved = 0;

    try {
      const serverRes = await purgeServerPeriodDataApi(targetPeriodId, activeBranchIdRef.current);
      serverRemoved = Number(serverRes?.removedServerRows || 0);
    } catch (err: any) {
      console.warn('[PeriodPurge] Server cascade purge warning:', err?.message || err);
    }

    const { updatedDb, nextPeriodId, removedCount } = purgePeriodData(db, targetPeriodId);

    if (activePeriodId === targetPeriodId && nextPeriodId) {
      selectActivePeriod(nextPeriodId, activeBranchIdRef.current);
    }

    handleUpdateDatabase(updatedDb);
    setCleanupTargetPeriod(null);
    setCleanupConfirmInput('');

    const totalRemoved = removedCount + serverRemoved;
    feedback.success(
      `دوره مالی «${pName}» و تمامی ${toPersianDigits(totalRemoved)} رکورد اختصاصی آن (کلاینت و سرور حسابداری/انبار/فروش) بدون تاثیر بر سایر دوره‌ها حذف شد.`
    );
  };


  // Wait for initial server/session probe (never block LoginScreen on heavy IndexedDB load in Postgres mode)
  const isPgDisconnected = serverStatus?.mode === 'postgres' && !serverStatus?.connected;
  const needsDbBeforeRender =
    !db && !isPgDisconnected && (serverMode !== 'postgres' || (Boolean(currentUser) && !postLoginLoading?.active));
  if (isBootCheckingAuth || needsDbBeforeRender) {
    return (
      <div className="min-h-screen bg-slate-100 dark:bg-slate-900 flex items-center justify-center font-sans" dir="rtl">
        <div className="text-center space-y-3">
          <RefreshCw className="h-10 w-10 text-rose-500 animate-spin mx-auto" />
          <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
            {isBootCheckingAuth ? 'در حال بررسی وضعیت سرور و نشست کاربری...' : 'در حال آماده‌سازی فضای کاری سامانه گاتان...'}
          </p>
        </div>
      </div>
    );
  }

  // Guard: User Login & Post-Auth Database Loading
  if (!currentUser || postLoginLoading?.active) {
    return (
      <LoginScreen 
        users={db?.users || []}
        serverMode={serverMode}
        publicUsers={publicUsers}
        branches={branches}
        initialBranchId={activeBranchId}
        onLoginSuccess={handleLoginSuccess}
        loadingState={postLoginLoading}
        postgresConnectionError={
          isPgDisconnected
            ? (serverStatus?.error || 'اتصال به پایگاه داده PostgreSQL برقرار نیست.')
            : null
        }
        onRetryPostgresConnection={retryBootConnection}
      />
    );
  }

  if (!db) {
    return null;
  }

  const activeBranchesList: BranchStatusItem[] = branches.filter((b) => b.isActive !== false);
  const allowedBranchesForUser: BranchStatusItem[] = getAllowedBranches<BranchStatusItem>(
    currentUser,
    activeBranchesList.length > 0 ? activeBranchesList : DEFAULT_BRANCHES
  );
  const activeBranch: BranchStatusItem =
    branches.find((b) => b.id === activeBranchId) ||
    allowedBranchesForUser[0] ||
    DEFAULT_BRANCHES[0];


  const navItems: Array<{
    id: SystemTabId;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
  }> = [
    { id: 'items', label: 'مدیریت کالا و انبارگردانی', shortLabel: 'کالا و انبارگردانی', icon: <Boxes className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'suppliers', label: 'تامین کنندگان', shortLabel: 'تامین‌کنندگان', icon: <Users2 className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'customers', label: 'مشتریان', shortLabel: 'مشتریان', icon: <Users className="h-4.5 w-4.5 text-emerald-400 shrink-0" /> },
    { id: 'sales', label: 'فروش و صندوق (POS)', shortLabel: 'فروش و صندوق', icon: <ShoppingBag className="h-4.5 w-4.5 text-emerald-400 shrink-0" /> },
    { id: 'cogs', label: 'بهای قیمت تمام شده (COGS)', shortLabel: 'بهای تمام‌شده', icon: <Coins className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'production_planning', label: 'برنامه‌ریزی تولید و سفارشات', shortLabel: 'برنامه‌ریزی تولید', icon: <Calendar className="h-4.5 w-4.5 text-emerald-400 shrink-0" /> },
    { id: 'daily_waste_surplus', label: 'مازاد و ضایعات روزانه', shortLabel: 'مازاد و ضایعات', icon: <Recycle className="h-4.5 w-4.5 text-amber-400 shrink-0" /> },
    { id: 'procurement', label: 'سفارش کالا', shortLabel: 'سفارش کالا', icon: <FileCheck className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'treasury', label: 'وجوه نقد و بانک (خزانه)', shortLabel: 'خزانه‌داری', icon: <Coins className="h-4.5 w-4.5 text-emerald-400 shrink-0" /> },
    { id: 'accounting', label: 'حسابداری دوبل و دفترکل', shortLabel: 'حسابداری و دفترکل', icon: <BookOpen className="h-4.5 w-4.5 text-sky-400 shrink-0" /> },
    { id: 'payroll', label: 'حقوق و دستمزد', shortLabel: 'حقوق و دستمزد', icon: <GraduationCap className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'expenses', label: 'هزینه‌ها و مخارج سربار', shortLabel: 'هزینه‌ها و سربار', icon: <Landmark className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'dibal_scale', label: 'مدیریت ترازوی دیبال (Dibal M-525)', shortLabel: 'ترازوی دیبال', icon: <Scale className="h-4.5 w-4.5 shrink-0" /> },
    { id: 'online_store', label: 'فروش و منوی آنلاین', shortLabel: 'فروش و منوی آنلاین', icon: <ShoppingBag className="h-4.5 w-4.5 text-amber-400 shrink-0" /> },
    { id: 'sepidar_pos', label: 'مدیریت سرویس صندوق سپیدار', shortLabel: 'سرویس صندوق سپیدار', icon: <Database className="h-4.5 w-4.5 text-cyan-400 shrink-0" /> },
    { id: 'saman_accounting', label: 'مدیریت اطلاعات حسابداری Saman', shortLabel: 'حسابداری Saman', icon: <HardDrive className="h-4.5 w-4.5 text-indigo-400 shrink-0" /> },
    { id: 'cloud_sync', label: 'دیتابیس، کاربران و PostgreSQL', shortLabel: 'دیتابیس و کاربران', icon: <Server className="h-4.5 w-4.5 text-emerald-400 shrink-0" /> },
  ];

  const accessibleNavItems = navItems.filter((item) => canAccessTab(currentUser, item.id));
  const navGroups: Array<{ id: string; title: string; items: typeof navItems }> = [
    { id: 'sales_customers', title: 'فروش و مشتریان', ids: ['sales', 'customers', 'online_store', 'dibal_scale'] as SystemTabId[] },
    { id: 'inventory_production', title: 'انبار و تولید', ids: ['items', 'production_planning', 'daily_waste_surplus', 'cogs'] as SystemTabId[] },
    { id: 'finance', title: 'مالی و حسابداری', ids: ['accounting', 'treasury', 'expenses'] as SystemTabId[] },
    { id: 'hr_procurement', title: 'منابع انسانی و تدارکات', ids: ['payroll', 'procurement', 'suppliers'] as SystemTabId[] },
    { id: 'system', title: 'یکپارچه‌سازی و سیستم', ids: ['sepidar_pos', 'saman_accounting', 'cloud_sync'] as SystemTabId[] },
  ]
    .map((group) => ({
      id: group.id,
      title: group.title,
      items: group.ids
        .map((id) => accessibleNavItems.find((item) => item.id === id))
        .filter((item): item is (typeof navItems)[number] => Boolean(item)),
    }))
    .filter((group) => group.items.length > 0);
  const activeNavItem = navItems.find((item) => item.id === activeTab);

  const handleSelectNavTab = (tabId: SystemTabId) => {
    setActiveTab(tabId);
    setMobileHasSelectedForm(true);
    setIsMobileMenuOpen(false);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleLogoutClick = () => {
    setIsMobileMenuOpen(false);
    askConfirm(
      'خروج از حساب کاربری',
      'آیا مایل به خروج از سامانه گاتان هستید؟ برای ورود مجدد نیاز به نام کاربری و رمز عبور خواهد بود.',
      async () => {
        if (serverMode === 'postgres') {
          await logoutFromPostgres();
        }
        lastSyncedDbRef.current = null;
        collectionVersionsRef.current = {};
        setMobileHasSelectedForm(false);
        setIsMobileMenuOpen(false);
        setCurrentUser(null);
      }
    );
  };

  return (
    <div className="min-h-screen bg-[#e8eef5] dark:bg-[#09090b] text-slate-900 dark:text-[#fafafa] font-sans flex flex-col" dir="rtl">
      
      {/* ================= HEADER TOP BAR ================= */}
      <header className="bg-white/95 dark:bg-[#0d0d0f]/95 backdrop-blur-md text-slate-900 dark:text-white shadow-[0_2px_14px_-4px_rgba(15,23,42,0.09)] dark:shadow-xl px-2.5 py-1.5 lg:px-6 lg:py-4 sticky top-0 z-40 border-b border-slate-300/80 dark:border-zinc-800/80">
        
        {/* COMPACT MOBILE & TABLET HEADER (< lg) */}
        <div className="lg:hidden flex flex-col gap-1">
          {/* Primary Compact Row: 3-dot Menu + Active Form Title + Theme Toggle + DB Status Icon */}
          <div className="flex items-center justify-between gap-2 min-h-[36px]">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => {
                  if (!mobileHasSelectedForm) {
                    setMobileHasSelectedForm(true);
                  } else {
                    setIsMobileMenuOpen((prev) => !prev);
                  }
                }}
                aria-label="منوی بخش‌های سامانه"
                aria-expanded={isMobileMenuOpen || !mobileHasSelectedForm}
                className={`h-9 w-9 -mr-1 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                  isMobileMenuOpen
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-zinc-800/80 active:bg-slate-200 dark:active:bg-zinc-800'
                }`}
              >
                {isMobileMenuOpen ? <X className="h-5 w-5" /> : <MoreVertical className="h-5 w-5" />}
              </button>

              <div className="h-7 w-7 rounded-lg bg-[#F7F1E7] dark:bg-[#493126] border border-[#D7C5B0] dark:border-[#B98250]/40 flex items-center justify-center shrink-0">
                <GattanBrandMark size={20} variant={isDark ? 'dark' : 'light'} />
              </div>

              <h1 className="text-[13px] font-black tracking-tight text-slate-900 dark:text-white truncate">
                {mobileHasSelectedForm ? (activeNavItem?.label || 'سامانه گاتان') : 'سامانه جامع گاتان'}
              </h1>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Mobile PWA Install Trigger */}
              <PWAInstallButton compact />

              {/* Mobile Compact Theme Switcher */}
              <button
                type="button"
                onClick={toggleTheme}
                className="h-8 w-8 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                title={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
                aria-label={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
              >
                {isDark ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5 text-indigo-600" />}
              </button>

              {/* Compact DB Status Icon + Label */}
              <button
                type="button"
                onClick={() => {
                  void handleQuickPostgresSyncClick();
                }}
                disabled={pgSyncState === 'syncing'}
                className={`h-8 px-2 rounded-lg border flex items-center gap-1 text-[10px] font-bold shrink-0 transition-colors cursor-pointer ${
                  serverMode === 'postgres'
                    ? pgSyncState === 'error'
                      ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                    : 'bg-amber-50 dark:bg-zinc-900 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-zinc-800'
                }`}
                title={
                  serverMode === 'postgres'
                    ? (lastPgSyncTime ? `کلیک برای بروزرسانی از PostgreSQL — آخرین همگام‌سازی: ${lastPgSyncTime}` : 'کلیک برای بروزرسانی اطلاعات از PostgreSQL')
                    : 'کلیک برای بررسی اتصال و بروزرسانی از PostgreSQL'
                }
              >
                {serverMode === 'postgres' ? (
                  <>
                    <Server className={`h-3.5 w-3.5 shrink-0 ${pgSyncState === 'syncing' ? 'animate-spin text-sky-500 dark:text-sky-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
                    <span className="whitespace-nowrap">{pgSyncState === 'syncing' ? 'همگام‌سازی' : 'متصل'}</span>
                  </>
                ) : (
                  <>
                    <HardDrive className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="whitespace-nowrap">محلی</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Slim Secondary Meta Row: Branch Switcher + Period Selector + User Name + Logout */}
          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200 dark:border-zinc-800/70 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <div className="flex items-center gap-1 min-w-0 shrink">
                <Building2 className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                {allowedBranchesForUser.length > 1 ? (
                  <select
                    aria-label="شعبه فعال"
                    disabled={isSwitchingBranch}
                    className="mobile-compact-select bg-slate-100 dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 font-bold max-w-[115px] truncate outline-none"
                    value={activeBranchId}
                    onChange={(e) => handleSwitchBranch(e.target.value)}
                  >
                    {allowedBranchesForUser.map((b) => (
                      <option key={b.id} value={b.id} className="bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">
                        {b.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="font-bold text-slate-800 dark:text-zinc-200 truncate max-w-[100px]">
                    {activeBranch?.name}
                  </span>
                )}
              </div>

              <span className="text-slate-300 dark:text-zinc-700 select-none shrink-0" aria-hidden="true">·</span>

              <div className="flex items-center gap-1 min-w-0 shrink">
                <Calendar className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <select
                  aria-label="دوره کاری"
                  className="mobile-compact-select bg-slate-100 dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 font-bold max-w-[125px] truncate outline-none"
                  value={activePeriodId}
                  onChange={(e) => selectActivePeriod(e.target.value, activeBranchIdRef.current)}
                >
                  {db.periods.map(p => (
                    <option key={p.id} value={p.id} className="bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">{p.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-1 min-w-0 shrink-0">
              <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 truncate max-w-[78px]">
                {currentUser.fullName || currentUser.name || currentUser.username}
              </span>
              <button
                type="button"
                onClick={handleLogoutClick}
                className="h-7 w-7 rounded-lg flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                title="خروج از حساب"
                aria-label="خروج از حساب"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* FULL DESKTOP HEADER (>= lg) */}
        <div className="hidden lg:flex max-w-7xl mx-auto flex-row items-center justify-between gap-4">
          
          {/* Logo Title */}
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#F7F1E7] dark:bg-[#493126] border border-[#D7C5B0] dark:border-[#B98250]/40 flex items-center justify-center shadow-sm shrink-0">
              <GattanBrandMark size={28} variant={isDark ? 'dark' : 'light'} />
            </div>
            <div>
              <h1 className="text-lg font-black tracking-tight text-slate-900 dark:text-white flex items-center gap-1.5 font-sans">
                سامانه جامع و یکپارچه گاتان
                <span className="text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 px-2 py-0.5 rounded-full">نسخه ۱.۴</span>
              </h1>
              <p className="text-[10.5px] text-slate-500 dark:text-zinc-400 mt-0.5 font-medium">پلتفرم پیشرفته کارگاهی انبارداری، حسابداری، خرید و بهای قیمت تمام شده محصول</p>
            </div>
          </div>

          {/* Quick status trackers */}
          <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold">
            
            {/* PWA Install Button */}
            <PWAInstallButton />

            {/* Light / Dark Theme Switcher */}
            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 px-3 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
              title={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
              aria-label={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
            >
              {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-600" />}
              <span>{isDark ? 'تم روشن' : 'تم تیره'}</span>
            </button>

            {/* PostgreSQL / Local Mode Status Indicator — Direct Sync Trigger */}
            <button
              type="button"
              onClick={() => {
                void handleQuickPostgresSyncClick();
              }}
              disabled={pgSyncState === 'syncing'}
              className={`p-2 px-3 rounded-xl border flex items-center gap-1.5 transition-all shadow-xs cursor-pointer ${
                serverMode === 'postgres'
                  ? pgSyncState === 'error'
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/60'
                  : 'bg-slate-100 dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border-slate-200 dark:border-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-800'
              }`}
              title={lastPgSyncTime ? `کلیک برای بروزرسانی اطلاعات دیتابیس — آخرین همگام‌سازی: ${lastPgSyncTime}` : 'کلیک برای بروزرسانی اطلاعات دیتابیس PostgreSQL'}
            >
              {serverMode === 'postgres' ? (
                <>
                  <Server className={`h-4 w-4 ${pgSyncState === 'syncing' ? 'animate-spin text-sky-500 dark:text-sky-400' : 'text-emerald-600 dark:text-emerald-400'}`} />
                  <span>{pgSyncState === 'syncing' ? 'در حال همگام‌سازی...' : 'PostgreSQL متصل'}</span>
                </>
              ) : (
                <>
                  <HardDrive className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  <span>ذخیره محلی (آفلاین)</span>
                </>
              )}
            </button>

            {/* Quick Backup shortcut (icon-compact to stay distinct from Database panel's full manager button) */}
            <button
              type="button"
              onClick={() => setShowBackupPanel(true)}
              className="p-2 px-2.5 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-300 flex items-center gap-1.5 cursor-pointer transition-colors relative whitespace-nowrap shrink-0"
              title="پشتیبان‌گیری سریع و بازیابی دیتابیس"
              aria-label="پشتیبان‌گیری سریع و بازیابی دیتابیس"
            >
              <Database className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <span className="hidden xl:inline">پشتیبان سریع</span>
            </button>

            {/* Active Branch & Period Switchers */}
            <div className="h-9 w-[1px] bg-slate-200 dark:bg-zinc-800 hidden md:block" />

            <div className="flex items-center gap-1.5">
              <Building2 className={`h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0 ${isSwitchingBranch ? 'animate-pulse' : ''}`} />
              {allowedBranchesForUser.length > 1 ? (
                <select
                  id="active-branch-selector"
                  aria-label="انتخاب شعبه فعال"
                  disabled={isSwitchingBranch}
                  className="bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-100 p-1.5 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-800 text-xs font-bold focus:border-emerald-500 outline-none cursor-pointer disabled:opacity-60"
                  value={activeBranchId}
                  onChange={(e) => handleSwitchBranch(e.target.value)}
                >
                  {allowedBranchesForUser.map((b) => (
                    <option key={b.id} value={b.id} className="bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">
                      {b.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-800 dark:text-zinc-200">
                  {activeBranch?.name}
                </span>
              )}
              {allowedBranchesForUser.length > 1 && isAdminUser(currentUser) && (
                <button
                  type="button"
                  onClick={() => setShowCopyFromBranchModal(true)}
                  className="p-1.5 bg-slate-100 dark:bg-zinc-800 border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg cursor-pointer transition-colors"
                  title="کپی اطلاعات از شعبه دیگر"
                  aria-label="کپی اطلاعات از شعبه دیگر"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1">
              <span className="text-slate-500 dark:text-zinc-500 hidden xl:inline ml-1">دوره کاری:</span>
              <select
                id="active-period-selector"
                className="bg-white dark:bg-zinc-900 text-slate-900 dark:text-zinc-200 p-1.5 px-2.5 rounded-lg border border-slate-300 dark:border-zinc-800 text-xs font-bold focus:border-emerald-500 outline-none"
                value={activePeriodId}
                onChange={(e) => {
                  selectActivePeriod(e.target.value, activeBranchIdRef.current);
                }}
              >
                {db.periods.map(p => (
                  <option key={p.id} value={p.id} className="bg-white dark:bg-zinc-950 text-slate-900 dark:text-zinc-100">{p.name}</option>
                ))}
              </select>
              {isAdminUser(currentUser) && (
                <button
                  type="button"
                  onClick={() => setShowPeriodManager(true)}
                  className="p-1.5 px-2.5 bg-slate-100 dark:bg-zinc-800 border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-700 hover:text-slate-900 dark:hover:text-white rounded-lg text-[10px] font-bold cursor-pointer transition-colors"
                >
                  + جدید
                </button>
              )}
            </div>

            {/* Current user & logout */}
            <div className="flex items-center gap-2 p-1.5 px-3 bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl">
              <div>
                <span className="block text-[9.5px] text-slate-500 dark:text-zinc-500">{currentUser.role}</span>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">{currentUser.fullName || currentUser.name || currentUser.username}</span>
              </div>
              <button
                onClick={handleLogoutClick}
                className="p-1 border border-slate-300 dark:border-zinc-800 hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white rounded-lg cursor-pointer transition-all"
                title="خروج از حساب"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>

          </div>

        </div>
      </header>

      {/* ================= MOBILE SLIDE-OVER MENU DRAWER (3-DOT TRIGGERED) ================= */}
      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex justify-start" dir="rtl">
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm transition-opacity"
            onClick={() => setIsMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[84vw] max-w-[310px] h-full bg-white dark:bg-[#0d0d0f] border-l border-slate-200 dark:border-zinc-800 shadow-2xl flex flex-col animate-fadeIn">
            {/* Drawer Header */}
            <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800/80 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-xl bg-emerald-600 flex items-center justify-center shrink-0">
                  <Boxes className="h-4.5 w-4.5 text-white" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-black text-slate-900 dark:text-white truncate">بخش‌های مدیریتی سامانه</div>
                  <div className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                    {currentUser.fullName || currentUser.name || currentUser.username} · {currentUser.role}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                className="h-9 w-9 rounded-xl flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
                aria-label="بستن منو"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Scrollable Grouped Module List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs font-extrabold">
              {navGroups.map((group, groupIdx) => (
                <div key={group.id} className={groupIdx > 0 ? 'pt-2.5 border-t border-slate-200/80 dark:border-zinc-800/70' : ''}>
                  <div className="px-2.5 pb-1.5 text-[10px] font-bold text-slate-500 dark:text-zinc-500 tracking-wide">
                    {group.title}
                  </div>
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const isActive = activeTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectNavTab(item.id)}
                          className={`w-full text-right px-3 py-2.5 min-h-[42px] rounded-xl flex items-center gap-2.5 transition-all cursor-pointer ${
                            isActive
                              ? 'bg-emerald-50 dark:bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 font-bold border border-emerald-200 dark:border-emerald-500/25'
                              : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800/50 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Drawer Footer Utilities */}
            <div className="p-3 border-t border-slate-200 dark:border-zinc-800/80 bg-slate-50 dark:bg-zinc-950/60 space-y-2 text-xs">
              <button
                type="button"
                onClick={toggleTheme}
                className="w-full px-3 py-2 min-h-[40px] bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl text-slate-800 dark:text-zinc-200 flex items-center justify-center gap-2 text-[11px] font-bold cursor-pointer transition-colors"
              >
                {isDark ? <Sun className="h-4 w-4 text-amber-400 shrink-0" /> : <Moon className="h-4 w-4 text-indigo-600 shrink-0" />}
                <span>{isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    setShowBackupPanel(true);
                  }}
                  className="px-2.5 py-2 min-h-[40px] bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-200 flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer relative"
                >
                  <Database className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>پشتیبان‌گیری</span>
                </button>

                {isAdminUser(currentUser) ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsMobileMenuOpen(false);
                      setShowPeriodManager(true);
                    }}
                    className="px-2.5 py-2 min-h-[40px] bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-200 flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer"
                  >
                    <FolderKanban className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>مدیریت دوره‌ها</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleLogoutClick}
                    className="px-2.5 py-2 min-h-[40px] bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/25 hover:bg-rose-100 dark:hover:bg-rose-950/70 rounded-xl text-rose-700 dark:text-rose-300 flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5 shrink-0" />
                    <span>خروج</span>
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-zinc-500 px-1 pt-0.5">
                <span className="truncate">
                  {serverMode === 'postgres'
                    ? (lastPgSyncTime ? `PostgreSQL متصل · ${lastPgSyncTime}` : 'PostgreSQL متصل')
                    : 'ذخیره محلی (آفلاین)'}
                </span>
                {isAdminUser(currentUser) && (
                  <button
                    type="button"
                    onClick={handleLogoutClick}
                    className="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 font-bold flex items-center gap-1 cursor-pointer shrink-0 mr-2"
                  >
                    <LogOut className="h-3 w-3" />
                    <span>خروج</span>
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Offline Mode / Durable Outbox / First-Time Migration / Sync Conflict Banner */}
      {(!browserOnline || pendingOutboxCount > 0 || showLocalMigrationBanner || syncNotice) && (
        <div className="max-w-7xl w-full mx-auto px-2.5 sm:px-4 md:px-6 lg:px-8 pt-3 lg:pt-4 space-y-2">
          {(!browserOnline || pendingOutboxCount > 0) && (
            <div
              className={`p-3 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 text-xs ${
                !browserOnline
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/50 text-amber-950 dark:text-amber-100'
                  : 'bg-sky-50 dark:bg-sky-950/35 border-sky-300 dark:border-sky-700/45 text-sky-950 dark:text-sky-100'
              }`}
            >
              <div className="flex items-center gap-2.5 leading-relaxed">
                {!browserOnline ? (
                  <WifiOff className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                ) : (
                  <RefreshCw className={`h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0 ${isRetryingOutbox ? 'animate-spin' : ''}`} />
                )}
                <div>
                  <strong className={!browserOnline ? 'text-amber-900 dark:text-amber-300' : 'text-sky-900 dark:text-sky-300'}>
                    {!browserOnline
                      ? 'اتصال اینترنت یا سرور قطع است — حالت کار آفلاین فعال می‌باشد'
                      : `صف همگام‌سازی آفلاین: ${toPersianDigits(pendingOutboxCount)} تغییر در انتظار ارسال به سرور`}
                  </strong>
                  <span className="block text-[11px] opacity-85">
                    {pendingOutboxCount > 0
                      ? `${toPersianDigits(pendingOutboxCount)} رکورد ثبت‌شده به‌صورت امن در حافظه دستگاه ذخیره شده و به‌محض اتصال بدون از دست رفتن اطلاعات با سرور ادغام می‌شود.`
                      : 'می‌توانید به ثبت سفارش، فروش و سایر عملیات ادامه دهید؛ تغییرات در حافظه داخلی دستگاه محفوظ می‌ماند.'}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isRetryingOutbox}
                  onClick={handleRetryOfflineSyncNow}
                  className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold px-3 py-1.5 rounded-xl cursor-pointer transition-colors flex items-center gap-1.5"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isRetryingOutbox ? 'animate-spin' : ''}`} />
                  <span>ارسال مجدد اکنون</span>
                </button>
                {pendingOutboxCount > 0 && (
                  <button
                    type="button"
                    onClick={handleDownloadEmergencyOutbox}
                    className="bg-white dark:bg-zinc-900 hover:bg-amber-100 dark:hover:bg-zinc-800 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700/50 font-bold px-3 py-1.5 rounded-xl cursor-pointer transition-colors flex items-center gap-1.5"
                  >
                    <FileJson className="h-3.5 w-3.5" />
                    <span>دانلود پشتیبان صف (JSON)</span>
                  </button>
                )}
              </div>
            </div>
          )}
          {showLocalMigrationBanner && serverMode === 'postgres' && isAdminUser(currentUser) && (
            <div className="p-4 rounded-2xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-700/40 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <div className="text-blue-900 dark:text-blue-200 leading-relaxed">
                <strong className="text-blue-950 dark:text-white block mb-0.5">پایگاه داده PostgreSQL هنوز خالی است!</strong>
                <span>آیا مایلید داده‌های فعلی ذخیره شده در مرورگر (دوره‌ها، کالاها، فرمول‌ها و سوابق) را به عنوان اطلاعات اولیه مشترک به PostgreSQL منتقل کنید؟</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleMigrateLocalToPostgres}
                  className="bg-blue-600 hover:bg-blue-500 text-white font-bold px-4 py-2 rounded-xl cursor-pointer transition-colors"
                >
                  انتقال به PostgreSQL
                </button>
                <button
                  type="button"
                  onClick={() => setShowLocalMigrationBanner(false)}
                  className="bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-300 border border-slate-300 dark:border-zinc-700 font-bold px-3 py-2 rounded-xl cursor-pointer"
                >
                  بعداً
                </button>
              </div>
            </div>
          )}
          {syncNotice && (
            <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/40 flex items-center justify-between gap-3 text-xs text-amber-950 dark:text-amber-200">
              <span>{syncNotice}</span>
              <button
                type="button"
                onClick={() => setSyncNotice(null)}
                className="text-amber-700 dark:text-amber-400 hover:text-amber-950 dark:hover:text-white font-bold cursor-pointer"
              >
                بستن
              </button>
            </div>
          )}
        </div>
      )}


      {/* ================= MAIN DASHBOARD BOARD ================= */}
      <main className="flex-grow max-w-7xl w-full mx-auto p-2 sm:p-4 md:p-6 lg:p-8 grid grid-cols-1 lg:grid-cols-4 gap-3 lg:gap-6">
        
        {/* NAVIGATION SIDEBAR: Always visible on desktop; on mobile starts open until user selects a form, then collapses behind the 3-dot button */}
        <nav
          className={`${
            mobileHasSelectedForm ? 'hidden lg:flex' : 'flex'
          } lg:col-span-1 bg-white dark:bg-[#0d0d0f] p-3.5 sm:p-5 rounded-2xl lg:rounded-3xl border border-slate-300/75 dark:border-zinc-800/80 shadow-md dark:shadow-2xl h-fit space-y-1 select-none flex-col justify-between`}
        >
          <div>
            <div className="pb-2.5 lg:pb-3 mb-3 lg:mb-4 border-b border-slate-200 dark:border-zinc-800/80 flex items-center justify-between gap-2">
              <h3 className="text-xs font-black text-slate-700 dark:text-zinc-500 tracking-wider">بخش‌های مدیریتی سامانه</h3>
              <span className="lg:hidden text-[10px] text-slate-500 dark:text-zinc-500 font-medium">یک بخش را انتخاب کنید</span>
            </div>

            <div className="space-y-3.5 text-xs font-extrabold font-sans">
              {navGroups.map((group, groupIdx) => (
                <div key={group.id} className={groupIdx > 0 ? 'pt-3 border-t border-slate-200/80 dark:border-zinc-800/70' : ''}>
                  <div className="px-2.5 pb-1.5 text-[10px] font-bold text-slate-500 dark:text-zinc-500 tracking-wide">
                    {group.title}
                  </div>
                  <div className="space-y-1">
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectNavTab(item.id)}
                        className={`w-full text-right px-3 py-2.5 min-h-[42px] rounded-xl flex items-center gap-2.5 transition-all cursor-pointer ${
                          activeTab === item.id
                            ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-400 font-black border-r-[3px] border-emerald-600 dark:border-emerald-500 shadow-xs'
                            : 'text-slate-700 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-zinc-800/40 hover:text-slate-950 dark:hover:text-zinc-200'
                        }`}
                      >
                        {item.icon}
                        <span className="truncate">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Mobile Quick Actions on Initial Menu View */}
          <div className="lg:hidden mt-4 pt-3 border-t border-slate-200 dark:border-zinc-800/80 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setShowBackupPanel(true)}
              className="px-3 py-2.5 bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-200 flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer"
            >
              <Database className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>پشتیبان و بازیابی</span>
            </button>
            {isAdminUser(currentUser) && (
              <button
                type="button"
                onClick={() => setShowPeriodManager(true)}
                className="px-3 py-2.5 bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl text-slate-700 dark:text-zinc-200 flex items-center justify-center gap-1.5 text-[11px] font-bold cursor-pointer"
              >
                <FolderKanban className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>مدیریت دوره‌ها</span>
              </button>
            )}
          </div>

          <div className="hidden lg:block mt-8 border-t border-slate-200 dark:border-zinc-800 pt-4 space-y-2 text-[10px] text-slate-500 dark:text-zinc-500 font-normal leading-normal select-none">
            <div>شعبه فعال: <strong className="text-sky-700 dark:text-sky-400 block mt-0.5">{activeBranch?.name}</strong></div>
            <div>فعال در بازه مالی: <strong className="text-emerald-700 dark:text-emerald-400 block mt-0.5">{db.periods.find(p => p.id === activePeriodId)?.name}</strong></div>
            <div>
              {serverMode === 'postgres'
                ? 'اتصال مشترک چندکاربره با پایگاه داده PostgreSQL برقرار است.'
                : 'سامانه در حالت ذخیره محلی مرورگر (آفلاین) فعال می‌باشد.'}
            </div>
          </div>
        </nav>


        {/* RIGHT FLEXIBLE VIEWPORT CONTAINER */}
        <RbacModuleProvider user={currentUser} activeModule={activeTab}>
        <section className={`${mobileHasSelectedForm ? 'block' : 'hidden lg:block'} lg:col-span-3 space-y-4 lg:space-y-6 min-w-0`}>
          <OfflineErpQueueBanner />
          <Suspense fallback={<ErpTabFallback />}>
          
          {/* Item Management View */}
          {activeTab === 'items' && (
            <ItemManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId}
              activeBranchId={activeBranchId}
            />
          )}

          {/* Supplier Directory View */}
          {activeTab === 'suppliers' && (
            <SupplierManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId} 
            />
          )}

          {/* Customer Directory & Production Orders View */}
          {activeTab === 'customers' && (
            <CustomerManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId} 
              activeBranchId={activeBranchId}
              currentUserName={currentUser?.fullName || currentUser?.name || currentUser?.username || ''}
              currentUser={currentUser}
            />
          )}

          {/* Unified Sales, Fast POS, Invoices & Reports View */}
          {(activeTab === 'sales' || activeTab === 'pos') && (
            <SalesManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId}
              activeBranchId={activeBranchId}
              currentUser={currentUser}
              initialTab={activeTab === 'pos' ? 'checkout' : undefined}
            />
          )}

          {/* COGS Recipe & Cost-Sharing View */}
          {activeTab === 'cogs' && (
            <CogsManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId}
              activeBranchId={activeBranchId}
            />
          )}

          {/* Production Planning and Orders View */}
          {activeTab === 'production_planning' && (
            <ProductionPlanning
              db={db}
              onUpdateDb={handleUpdateDatabase}
              activePeriodId={activePeriodId}
              currentUser={currentUser}
              currentUserName={currentUser?.fullName || currentUser?.name || currentUser?.username || ''}
              activeBranchId={activeBranch?.id || ''}
              activeBranchName={activeBranch?.name || ''}
            />
          )}

          {/* Daily Waste, Surplus, Conversion Standards & Waste Sales View */}
          {activeTab === 'daily_waste_surplus' && (
            <DailyWasteSurplusManagement
              db={db}
              onUpdateDb={handleUpdateDatabase}
              activePeriodId={activePeriodId}
              currentUser={currentUser}
              currentUserName={currentUser?.fullName || currentUser?.name || currentUser?.username || ''}
              activeBranchId={activeBranch?.id || activeBranchId || 'main'}
              activeBranchName={activeBranch?.name || ''}
              onNavigateToProduction={() => handleSelectNavTab('production_planning')}
            />
          )}

          {/* Purchase Order Proposals View */}
          {activeTab === 'procurement' && (
            <ProcurementManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId}
              currentUser={currentUser}
              currentUserName={currentUser?.fullName || currentUser?.name || currentUser?.username || ''}
            />
          )}

          {/* Personnel Payroll & Insurance View */}
          {activeTab === 'payroll' && (
            <PayrollManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId} 
            />
          )}

          {/* Treasury & Bank Management View */}
          {activeTab === 'treasury' && db && (
            <TreasuryManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId} 
              askConfirm={askConfirm}
            />
          )}

          {/* Legacy `pos` tab is now unified directly inside `<SalesManagement />` above */}

          {/* Enterprise Double-Entry Accounting Core View */}
          {activeTab === 'accounting' && db && (
            <AccountingManagement
              db={db}
              onUpdateDb={handleUpdateDatabase}
              currentUser={currentUser}
              activeBranchId={activeBranchId}
              activePeriodId={activePeriodId}
            />
          )}

          {/* Operating Overheads & Real Expense Ledger View */}
          {activeTab === 'expenses' && (
            <ExpenseManagement 
              db={db} 
              onUpdateDb={handleUpdateDatabase} 
              activePeriodId={activePeriodId}
              activeBranchId={activeBranchId}
              currentUser={currentUser}
            />
          )}

          {/* Dibal Scale Integration View */}
          {activeTab === 'dibal_scale' && db && (
            <DibalScaleManagement
              db={db}
              onUpdateDb={handleUpdateDatabase}
              activePeriodId={activePeriodId}
            />
          )}

          {/* Unified Online Channels Hub (Shared Catalog, Cafe QR Menu & Online Storefront) */}
          {(activeTab === 'online_store' || activeTab === 'digital_menu') && db && (
            <OnlineChannelsHub
              db={db}
              onUpdateDb={handleUpdateDatabase}
              activePeriodId={activePeriodId}
              serverMode={serverMode}
              activeBranch={activeBranch}
              activeBranchId={activeBranchId}
              activeBranchSlug={activeBranch && !activeBranch.isDefault ? activeBranch.slug : undefined}
              onOpenPublicMenu={onOpenPublicMenu}
              onOpenPublicShop={onOpenPublicShop}
              refreshTrigger={onlineStoreRefreshTick}
              initialSection={activeTab === 'digital_menu' ? 'cafe_settings' : 'orders'}
            />
          )}

          {/* Isolated Sepidar POS (DbDasht_data) Service & Staging Module */}
          {activeTab === 'sepidar_pos' && db && (
            <SepidarPosManagement
              currentUser={currentUser}
              branches={branches}
              activeBranchId={activeBranchId}
              periods={db.periods || []}
              activePeriodId={activePeriodId}
              serverMode={serverMode}
              onRefreshFromServer={handleRefreshStatusAndPull}
            />
          )}

          {/* Isolated Saman Accounting (.sda) Service, Staging, Price Approval & Expense Reports Module */}
          {activeTab === 'saman_accounting' && db && (
            <SamanManagement
              db={db}
              onUpdateDb={handleUpdateDatabase}
              currentUser={currentUser}
              branches={branches}
              activeBranchId={activeBranchId}
              periods={db.periods || []}
              activePeriodId={activePeriodId}
              serverMode={serverMode}
              onRefreshFromServer={handleRefreshStatusAndPull}
            />
          )}

          {/* PostgreSQL Database, Users (RBAC) & Server View */}
          {activeTab === 'cloud_sync' && db && (
            <DatabaseServerPanel
              db={db}
              currentUser={currentUser}
              serverStatus={serverStatus}
              pgSyncState={pgSyncState}
              lastPgSyncTime={lastPgSyncTime}
              branches={branches}
              activeBranchId={activeBranchId}
              onSwitchBranch={handleSwitchBranch}
              onBranchesChanged={setBranches}
              onOpenCopyFromBranch={() => setShowCopyFromBranchModal(true)}
              onRefreshStatusAndPull={handleRefreshStatusAndPull}
              onMigrateLocalToPostgres={handleMigrateLocalToPostgres}
              onUpdateDb={handleUpdateDatabase}
              onOpenBackupPanel={() => setShowBackupPanel(true)}
              sqlServerUrl={sqlServerUrl}
              setSqlServerUrl={setSqlServerUrl}
              sqlServerApiKey={sqlServerApiKey}
              setSqlServerApiKey={setSqlServerApiKey}
              sqlServerAutoSync={sqlServerAutoSync}
              setSqlServerAutoSync={setSqlServerAutoSync}
              isSqlServerTesting={isSqlServerTesting}
              isSqlServerSyncing={isSqlServerSyncing}
              sqlServerStatusMessage={sqlServerStatusMessage}
              onTestSqlServerConnection={handleTestSqlServerConnection}
              onSaveToSqlServer={handleSaveToSqlServer}
              onRestoreFromSqlServer={handleRestoreFromSqlServer}
              onDownloadSqlServerScript={handleDownloadSqlServerScript}
            />
          )}
          </Suspense>
        </section>
        </RbacModuleProvider>
      </main>
      <CopyFromBranchModal
        open={showCopyFromBranchModal}
        onClose={() => setShowCopyFromBranchModal(false)}
        branches={allowedBranchesForUser}
        activeBranchId={activeBranchId}
        targetDb={db}
        targetPeriodId={activePeriodId}
        serverMode={serverMode}
        onUpdateDb={handleUpdateDatabase}
      />
      {showBackupPanel && (
        <Suspense fallback={null}>
          <DatabaseBackupModal
            isOpen={showBackupPanel}
            onClose={() => setShowBackupPanel(false)}
            db={db}
            currentUser={currentUser}
            serverMode={serverMode}
            backupRevision={backupRevision}
            onRestoreDatabase={handleRestoreFullDatabase}
            onExportExcelBackup={handleExportExcelBackup}
            onImportExcelBackup={handleImportExcelBackup}
            onExportDibalExcelBackup={handleExportDibalExcelBackup}
            onImportDibalExcelBackup={handleImportDibalExcelBackup}
            onPurgeAllDatabase={handlePurgeAllDatabase}
            askConfirm={askConfirm}
          />
        </Suspense>
      )}

      {/* ================= MODAL WINDOW B: TIME PERIODS MANAGER & FULL PERIOD COPY ================= */}
      {showPeriodManager && (
        <div className="fixed inset-0 overflow-y-auto bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-fade-in font-sans" dir="rtl">
          <div className="glass-card rounded-3xl p-6 max-w-xl w-full max-h-[90vh] overflow-y-auto space-y-5 text-zinc-100">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-white flex items-center gap-1.5">
                  <FolderKanban className="h-5 w-5 text-emerald-500" /> مدیریت دوره‌های زمانی و مالی
                </h3>
                <p className="text-[10.5px] text-zinc-400 mt-1">بخش‌های بهای تمام شده، انبارداری، تردد پرسنل و فروش محصولات بر اساس این دوره‌ها تفکیک می‌گردند.</p>
              </div>
              <div className="flex items-center gap-1.5">
                {db.periods.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (showFullCopyPanel) {
                        setShowFullCopyPanel(false);
                        setFullCopyResultMsg(null);
                      } else {
                        handleOpenFullPeriodCopy();
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-1.5 cursor-pointer transition-colors ${
                      showFullCopyPanel
                        ? 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                        : 'bg-sky-600/20 border border-sky-500/40 text-sky-300 hover:bg-sky-600/30'
                    }`}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{showFullCopyPanel ? 'بازگشت به ایجاد دوره' : 'کپی کامل دوره به دوره'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowPeriodManager(false);
                    setShowFullCopyPanel(false);
                    setEditingPeriod(null);
                  }}
                  className="p-1.5 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
                  title="بستن"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {showFullCopyPanel ? (
              (() => {
                const srcSummary = getPeriodRecordSummary(db, fullCopySourcePeriodId);
                const tgtSummary = getPeriodRecordSummary(db, fullCopyTargetPeriodId);
                const needsOverwriteConfirm = fullCopyMode === 'replace' && tgtSummary.totalRecords > 0;
                return (
                  <form
                    onSubmit={handleExecuteFullPeriodCopy}
                    className="space-y-4 bg-zinc-900/50 p-4 rounded-2xl border border-sky-500/30"
                  >
                    <div className="text-xs font-black text-sky-300 border-b border-zinc-800 pb-2 flex items-center justify-between">
                      <span className="flex items-center gap-1.5">
                        <Copy className="h-4 w-4" />
                        کپی کامل اطلاعات یک دوره به دوره دیگر
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowFullCopyPanel(false);
                          setFullCopyResultMsg(null);
                        }}
                        className="text-[10.5px] text-zinc-400 hover:text-white cursor-pointer"
                      >
                        انصراف
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10.5px] font-bold text-zinc-300 mb-1">
                          از دوره (مبدأ) *
                        </label>
                        <select
                          value={fullCopySourcePeriodId}
                          onChange={(e) => {
                            const nextSrc = e.target.value;
                            setFullCopySourcePeriodId(nextSrc);
                            if (nextSrc === fullCopyTargetPeriodId) {
                              const other = db.periods.find((p) => p.id !== nextSrc);
                              setFullCopyTargetPeriodId(other?.id || '');
                            }
                            setFullCopyResultMsg(null);
                            setFullCopyConfirmText('');
                          }}
                          className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl text-xs text-zinc-100 font-bold"
                        >
                          <option value="">-- انتخاب دوره مبدأ --</option>
                          {db.periods.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} {p.id === activePeriodId ? '(جاری)' : ''}
                            </option>
                          ))}
                        </select>
                        {fullCopySourcePeriodId && (
                          <div className="mt-1 text-[10px] text-emerald-400">
                            {toPersianDigits(srcSummary.totalRecords)} رکورد در {toPersianDigits(srcSummary.activeSectionCount)} بخش
                            ({toPersianDigits(srcSummary.masterRecords)} پایه + {toPersianDigits(srcSummary.operationalRecords)} عملیاتی)
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-bold text-zinc-300 mb-1">
                          به دوره (مقصد) *
                        </label>
                        <select
                          value={fullCopyTargetPeriodId}
                          onChange={(e) => {
                            setFullCopyTargetPeriodId(e.target.value);
                            setFullCopyResultMsg(null);
                            setFullCopyConfirmText('');
                          }}
                          className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl text-xs text-zinc-100 font-bold"
                        >
                          <option value="">-- انتخاب دوره مقصد --</option>
                          {db.periods
                            .filter((p) => p.id !== fullCopySourcePeriodId)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} {p.id === activePeriodId ? '(جاری)' : ''}
                              </option>
                            ))}
                        </select>
                        {fullCopyTargetPeriodId && (
                          <div
                            className={`mt-1 text-[10px] ${
                              tgtSummary.totalRecords > 0 ? 'text-amber-400' : 'text-emerald-400'
                            }`}
                          >
                            {tgtSummary.totalRecords > 0
                              ? `دارای ${toPersianDigits(tgtSummary.totalRecords)} رکورد فعلی`
                              : 'دوره مقصد خالی و آماده کپی است'}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10.5px] font-bold text-zinc-300 mb-1">
                          دامنه کپی اطلاعات
                        </label>
                        <select
                          value={fullCopyScope}
                          onChange={(e) => setFullCopyScope(e.target.value as FullPeriodCopyScope)}
                          className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl text-xs text-zinc-100"
                        >
                          <option value="all">کپی کامل تمام اطلاعات دوره (پایه + اسناد عملیاتی)</option>
                          <option value="master_only">فقط اطلاعات پایه و تنظیمات (بدون فاکتور، فروش، تردد و شمارش)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10.5px] font-bold text-zinc-300 mb-1">
                          نحوه اعمال در دوره مقصد
                        </label>
                        <select
                          value={fullCopyMode}
                          onChange={(e) => {
                            setFullCopyMode(e.target.value as 'replace' | 'append');
                            setFullCopyConfirmText('');
                          }}
                          className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-xl text-xs text-zinc-100"
                        >
                          <option value="replace">جایگزینی کامل دوره مقصد</option>
                          <option value="append">ادغام (افزودن موارد جدید بدون حذف داده‌های قبلی)</option>
                        </select>
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-sky-950/35 border border-sky-700/40 text-[10.5px] text-sky-200 leading-5">
                      روابط کالا و زیرکالا، فرمول‌های بهای تمام‌شده، دسته‌بندی‌ها، انبارها و تنظیمات به‌صورت خودکار با شناسه‌های مستقل در دوره مقصد نگاشت می‌شوند. اسناد رسمی حسابداری و گردش‌های انبار سمت سرور (جهت جلوگیری از دوباره‌ثبتی مالی) کپی نمی‌شوند و مانده اول دوره از طریق افتتاحیه وارد می‌گردد.
                    </div>

                    {needsOverwriteConfirm && (
                      <div className="p-3 rounded-xl bg-rose-950/45 border border-rose-600/50 space-y-2 text-[11px] text-rose-200">
                        <div className="flex items-start gap-2 font-bold">
                          <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                          <span>
                            هشدار جایگزینی کامل: دوره مقصد دارای {toPersianDigits(tgtSummary.totalRecords)} رکورد است و در این حالت اطلاعات قبلی آن (در بخش‌های انتخاب‌شده) پاک و با اطلاعات دوره مبدأ جایگزین می‌شود. برای تأیید، عبارت <strong className="text-white">کپی کامل</strong> را وارد کنید:
                          </span>
                        </div>
                        <input
                          type="text"
                          value={fullCopyConfirmText}
                          onChange={(e) => setFullCopyConfirmText(e.target.value)}
                          placeholder="عبارت «کپی کامل» را تایپ کنید..."
                          className="w-full px-3 py-1.5 bg-zinc-950 border border-rose-500/60 rounded-xl text-xs text-white font-bold"
                        />
                      </div>
                    )}

                    {fullCopyResultMsg && (
                      <div className="p-3 rounded-xl bg-emerald-950/45 border border-emerald-600/50 space-y-2 text-[11px] text-emerald-200">
                        <div className="flex items-center gap-1.5 font-black text-emerald-300">
                          <CheckCircle className="h-4 w-4 shrink-0" />
                          <span>
                            کپی کامل از «{fullCopyResultMsg.sourceName}» به «{fullCopyResultMsg.targetName}» با موفقیت انجام شد!
                          </span>
                        </div>
                        <div>
                          مجموعاً <strong>{toPersianDigits(fullCopyResultMsg.totalCopied)} رکورد</strong> در{' '}
                          <strong>{toPersianDigits(fullCopyResultMsg.sectionsCount)} بخش</strong> منتقل شد
                          {fullCopyResultMsg.totalSkipped > 0
                            ? ` (${toPersianDigits(fullCopyResultMsg.totalSkipped)} مورد تکراری حفظ شد)`
                            : ''}.
                        </div>
                        {fullCopyResultMsg.breakdown.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {fullCopyResultMsg.breakdown.slice(0, 10).map((b) => (
                              <span
                                key={b.section}
                                className="px-2 py-0.5 rounded-md bg-emerald-900/50 border border-emerald-700/50 text-[10px]"
                              >
                                {b.title}: {toPersianDigits(b.copied)}
                              </span>
                            ))}
                            {fullCopyResultMsg.breakdown.length > 10 && (
                              <span className="text-[10px] text-emerald-300">
                                و {toPersianDigits(fullCopyResultMsg.breakdown.length - 10)} بخش دیگر...
                              </span>
                            )}
                          </div>
                        )}
                        {activePeriodId !== fullCopyResultMsg.targetId && (
                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                selectActivePeriod(fullCopyResultMsg.targetId, activeBranchIdRef.current);
                                setShowFullCopyPanel(false);
                                setShowPeriodManager(false);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                            >
                              ورود به دوره مقصد ({fullCopyResultMsg.targetName})
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={
                          !fullCopySourcePeriodId ||
                          !fullCopyTargetPeriodId ||
                          fullCopySourcePeriodId === fullCopyTargetPeriodId ||
                          (needsOverwriteConfirm && fullCopyConfirmText.trim() !== 'کپی کامل')
                        }
                        className="flex-grow bg-sky-600 hover:bg-sky-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold py-2.5 rounded-xl shadow cursor-pointer transition-colors"
                      >
                        اجرای کپی کامل اطلاعات دوره
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowFullCopyPanel(false);
                          setFullCopyResultMsg(null);
                        }}
                        className="px-4 py-2 bg-zinc-900 border border-zinc-800 text-zinc-300 rounded-xl text-xs font-bold cursor-pointer hover:bg-zinc-800"
                      >
                        بازگشت
                      </button>
                    </div>
                  </form>
                );
              })()
            ) : editingPeriod ? (
              <form onSubmit={handleSaveEditPeriod} className="space-y-4 bg-zinc-900/40 p-4 rounded-2xl border border-zinc-800">
                <div className="text-xs font-bold text-emerald-400 border-b border-zinc-800 pb-2 flex items-center justify-between">
                  <span>ویرایش دوره: {editingPeriod.name}</span>
                  <button 
                    type="button" 
                    onClick={() => setEditingPeriod(null)}
                    className="text-[10px] text-zinc-400 hover:text-white"
                  >
                    انصراف از ویرایش
                  </button>
                </div>
                
                <div>
                  <label htmlFor="edit-period-name-modal" className="block text-[10.5px] font-bold text-zinc-400 mb-1.5">نام دوره مالی</label>
                  <input
                    id="edit-period-name-modal"
                    type="text"
                    required
                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-800 rounded-xl text-xs text-zinc-100 placeholder-zinc-600 focus:border-emerald-500 outline-none transition-all font-bold"
                    value={editPeriodName}
                    onChange={(e) => setEditPeriodName(e.target.value)}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderShamsiDatePicker('edit-start-date', 'تاریخ شروع دوره (انتخابگر شمسی)', editPeriodStartDate, setEditPeriodStartDate)}
                  {renderShamsiDatePicker('edit-end-date', 'تاریخ پایان دوره (انتخابگر شمسی)', editPeriodEndDate, setEditPeriodEndDate)}
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="submit"
                    className="flex-grow bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold py-2 rounded-xl shadow cursor-pointer transition-colors"
                  >
                    ذخیره تغییرات دوره
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPeriod(null)}
                    className="px-4 py-2 bg-zinc-900 border border-zinc-800 text-zinc-300 rounded-xl text-xs font-bold cursor-pointer hover:bg-zinc-800 transition-colors"
                  >
                    انصراف
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleCreatePeriod} className="space-y-4">
                <div>
                  <label htmlFor="new-period-name-modal" className="block text-[10.5px] font-bold text-zinc-400 mb-1.5">نام دوره مالی جدید</label>
                  <input
                    id="new-period-name-modal"
                    type="text"
                    required
                    placeholder="مثال: دوره خرداد ۱۴۰۵"
                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-800 rounded-xl text-xs text-zinc-100 placeholder-zinc-600 focus:border-emerald-500 outline-none transition-all font-bold"
                    value={newPeriodName}
                    onChange={(e) => setNewPeriodName(e.target.value)}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderShamsiDatePicker('new-start-date', 'تاریخ شروع دوره (انتخابگر شمسی)', newPeriodStartDate, setNewPeriodStartDate)}
                  {renderShamsiDatePicker('new-end-date', 'تاریخ پایان دوره (انتخابگر شمسی)', newPeriodEndDate, setNewPeriodEndDate)}
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-950/25 border border-emerald-800/40 text-[11px] text-emerald-300 leading-5">
                  دوره جدید به‌صورت کاملاً ایزوله و خالی ایجاد می‌شود تا هیچ تداخلی با دوره‌های قبلی رخ ندهد. سپس می‌توانید کل اطلاعات یک دوره قبلی را یک‌جا با دکمه «کپی کامل دوره به دوره» منتقل کنید یا هر بخش را جداگانه کپی نمایید.
                </div>

                <div className="flex gap-2 pt-1 border-b border-zinc-800 pb-3">
                  <button
                    type="submit"
                    className="flex-grow bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold py-2 rounded-xl shadow cursor-pointer transition-colors"
                  >
                    افزودن دوره جدید
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPeriodManager(false)}
                    className="px-4 py-2 bg-zinc-900 border border-zinc-800 text-zinc-300 rounded-xl text-xs font-bold cursor-pointer hover:bg-zinc-800 transition-colors"
                  >
                    بستن
                  </button>
                </div>
              </form>
            )}

            {/* Existing periods listing with Copy, Edit & Delete actions */}
            <div className="space-y-2 pt-1 text-right">
              <span className="block text-[10.5px] font-bold text-zinc-400">دوره‌های مالی تعریف شده:</span>
              <div className="max-h-52 overflow-y-auto space-y-2 pr-1 border border-zinc-900 bg-zinc-900/25 p-2 rounded-xl">
                {db.periods.map(p => (
                  <div key={p.id} className="flex flex-col gap-1.5 bg-zinc-900/50 p-2.5 px-3.5 rounded-xl border border-zinc-800 text-xs">
                    <div className="flex items-center justify-between">
                      <span className={`font-black ${p.id === activePeriodId ? 'text-emerald-400' : 'text-zinc-200'}`}>
                        {p.name} {p.id === activePeriodId && ' (جاری)'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {db.periods.length >= 2 && (
                          <button
                            type="button"
                            onClick={() => handleOpenFullPeriodCopy(p.id)}
                            className="p-1 hover:bg-sky-950/40 text-sky-400 rounded cursor-pointer transition-colors"
                            title="کپی کامل اطلاعات این دوره به دوره دیگر"
                          >
                            <Copy className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setShowFullCopyPanel(false);
                            handleStartEditPeriod(p);
                          }}
                          className="p-1 hover:bg-indigo-950/40 text-indigo-400 rounded cursor-pointer transition-colors"
                          title="ویرایش تاریخ‌های دوره"
                        >
                          <Settings className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenCleanupModal(p)}
                          className="p-1 hover:bg-rose-950/40 text-rose-400 rounded cursor-pointer transition-colors"
                          title="پاکسازی هوشمند و حذف دوره مالی"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <div className="text-[10px] text-zinc-400 font-bold flex justify-start gap-4">
                      <span>تاریخ شروع: <strong className="font-mono text-emerald-500">{p.startDate ? toPersianDigits(p.startDate) : 'ثبت نشده'}</strong></span>
                      <span>تاریخ پایان: <strong className="font-mono text-rose-400">{p.endDate ? toPersianDigits(p.endDate) : 'ثبت نشده'}</strong></span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

          </div>
        </div>
      )}


      {excelRestoreProgress && (
        <div
          className="fixed inset-0 overflow-y-auto z-[320] flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 font-sans text-right"
          dir="rtl"
        >
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <RefreshCw className="w-5 h-5 text-emerald-600 dark:text-emerald-400 animate-spin" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                  {excelRestoreProgress.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {excelRestoreProgress.stage}
                </p>
              </div>
            </div>
            {excelRestoreProgress.detail && (
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/80 px-3 py-1.5 rounded-xl truncate">
                {excelRestoreProgress.detail}
              </div>
            )}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-bold text-emerald-700 dark:text-emerald-400">
                <span>پیشرفت عملیات</span>
                <span className="font-mono tabular-nums">
                  {toPersianDigits(Math.round(excelRestoreProgress.percent))}%
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${Math.max(5, Math.min(100, excelRestoreProgress.percent))}%` }}
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
              لطفاً تا پایان عملیات صفحه را نبندید یا بروزرسانی نکنید.
            </p>
          </div>
        </div>
      )}

      {confirmModal && (
        <div className="fixed inset-0 overflow-y-auto z-[350] flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 animate-fadeIn animate-duration-200 font-sans text-right" dir="rtl">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center gap-3 text-rose-500 mb-4">
              <div className="p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-2xl">
                <ShieldAlert className="h-6 w-6 text-rose-50/80 animate-pulse" />
              </div>
              <h3 className="text-base font-extrabold text-[#fafafa]">{confirmModal.title}</h3>
            </div>
            
            <p className="text-xs text-zinc-300 leading-relaxed font-semibold mb-6">
              {confirmModal.message}
            </p>
            
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 font-extrabold text-xs rounded-xl transition-colors cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal(null);
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-[#fafafa] font-extrabold text-xs rounded-xl shadow-lg border border-rose-500/15 transition-all cursor-pointer"
              >
                تایید و ادامه
              </button>
            </div>
          </div>
        </div>
      )}

      {cleanupTargetPeriod && db && (() => {
        const counts = getPeriodRecordCounts(db, cleanupTargetPeriod.id);
        const canConfirmDelete =
          cleanupConfirmInput.trim() === 'حذف دوره' || cleanupConfirmInput.trim() === 'پاکسازی دوره';
        return (
          <div className="fixed inset-0 overflow-y-auto z-[100] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in font-sans text-right" dir="rtl">
            <div className="bg-zinc-950 border border-zinc-800 rounded-3xl max-w-xl w-full p-6 space-y-5 shadow-2xl text-zinc-100 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 bg-rose-500/10 border border-rose-500/20 text-rose-400 rounded-2xl">
                    <Trash2 className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-white">حذف کامل دوره مالی (ایزوله)</h3>
                    <span className="text-[11px] font-bold text-zinc-400">
                      دوره انتخاب شده: {cleanupTargetPeriod.name} ({cleanupTargetPeriod.id})
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCleanupTargetPeriod(null)}
                  className="p-1.5 hover:bg-zinc-800 text-zinc-400 hover:text-white rounded-xl transition-colors cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="bg-rose-950/20 border border-rose-800/40 rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center gap-2 text-rose-400 font-bold text-xs">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>فقط اطلاعات این دوره ({toPersianDigits(counts.total)} رکورد) حذف می‌شود و هیچ داده‌ای به دوره‌های دیگر منتقل یا ادغام نمی‌گردد.</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-zinc-300 font-bold pt-1">
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    کالاها و محصولات: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.items + counts.products)}</strong>
                  </div>
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    فرمول‌های ساخت: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.formulas)}</strong>
                  </div>
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    پرسنل: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.personnel)}</strong>
                  </div>
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    فروش و خرید: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.salesTransactions + counts.purchaseInvoices)}</strong>
                  </div>
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    اسناد خزانه: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.treasuryDocs)}</strong>
                  </div>
                  <div className="bg-zinc-900/60 p-2 rounded-xl border border-zinc-800">
                    مشتریان و تامین: <strong className="text-rose-400 font-mono">{toPersianDigits(counts.customers + counts.suppliers)}</strong>
                  </div>
                </div>
              </div>

              <div className="space-y-2 pt-1 border-t border-zinc-800">
                <label className="block text-[11px] font-bold text-zinc-300">
                  جهت تایید نهایی حذف دوره، عبارت <strong className="text-rose-400 font-mono underline">حذف دوره</strong> را وارد نمایید:
                </label>
                <input
                  type="text"
                  value={cleanupConfirmInput}
                  onChange={(e) => setCleanupConfirmInput(e.target.value)}
                  placeholder="حذف دوره"
                  className="w-full px-3.5 py-2.5 bg-zinc-900 border border-zinc-800 rounded-xl text-xs font-bold text-white placeholder-zinc-600 focus:border-rose-500 outline-none transition-all font-mono text-center"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleExecuteSmartCleanup}
                  disabled={!canConfirmDelete}
                  className={`flex-1 py-2.5 rounded-xl text-xs font-bold transition-all shadow cursor-pointer ${
                    canConfirmDelete
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-zinc-800 text-zinc-600 cursor-not-allowed'
                  }`}
                >
                  حذف دوره
                </button>
                <button
                  type="button"
                  onClick={() => setCleanupTargetPeriod(null)}
                  className="px-5 py-2.5 bg-zinc-900 border border-zinc-800 text-zinc-300 rounded-xl text-xs font-bold hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  انصراف
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <PWAMobileInstallBanner
        variant="erp"
        appName="اپلیکیشن گاتان ERP"
        storageKey="gatan_erp_pwa_banner_v1"
      />
      <PWAUpdateToast />

    </div>
  );
}
