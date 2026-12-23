/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import bcrypt from 'bcryptjs';
import { User } from '../types';
import {
  KeyRound,
  ShieldAlert,
  UserCheck,
  Smartphone,
  RefreshCw,
  LogIn,
  Server,
  Sun,
  Moon,
  Building2,
  Database,
  CheckCircle2,
  Loader2,
  Circle,
  AlertTriangle,
  RotateCcw,
  ArrowRight,
  HardDrive,
} from 'lucide-react';
import { toPersianDigits } from '../utils/persianUtils';
import { useTheme } from '../utils/theme';
import {
  DEFAULT_BRANCHES,
  DEFAULT_BRANCH_ID,
  canAccessBranch,
  getAllowedBranches,
} from '../shared/branches';
import {
  loginWithPostgres,
  type PublicUserSummary,
} from '../services/postgresSyncService';
import { PWAInstallButton, PWAMobileInstallBanner } from './ui/PWAInstallButton';
import { GattanBrandMark } from './GattanBrandMark';

export interface LoginBranchOption {
  id: string;
  slug: string;
  name: string;
  isDefault?: boolean;
  isActive?: boolean;
}

export interface LoginDatabaseLoadingStep {
  id: string;
  label: string;
  detail?: string;
  status: 'pending' | 'active' | 'done' | 'error';
}

export interface LoginDatabaseLoadingState {
  active: boolean;
  userFullName: string;
  userRole?: string;
  branchName: string;
  serverMode: 'postgres' | 'local';
  progress: number;
  statusLine: string;
  steps: LoginDatabaseLoadingStep[];
  error?: string | null;
  canContinueOffline?: boolean;
  onRetry?: () => void;
  onContinueOffline?: () => void;
  onCancel?: () => void;
}

interface LoginScreenProps {
  users: User[];
  serverMode: 'postgres' | 'local';
  publicUsers?: PublicUserSummary[];
  branches?: LoginBranchOption[];
  initialBranchId?: string;
  onLoginSuccess: (user: User, branchId: string, authMode?: 'postgres' | 'local') => void;
  loadingState?: LoginDatabaseLoadingState | null;
  postgresConnectionError?: string | null;
  onRetryPostgresConnection?: () => void;
}

export default function LoginScreen({
  users,
  serverMode,
  publicUsers,
  branches,
  initialBranchId,
  onLoginSuccess,
  loadingState,
  postgresConnectionError,
  onRetryPostgresConnection,
}: LoginScreenProps) {
  const { isDark, toggleTheme } = useTheme();
  const selectableUsers =
    serverMode === 'postgres'
      ? (publicUsers && publicUsers.length > 0 ? publicUsers : [])
      : users;

  const activeBranches = useMemo<LoginBranchOption[]>(() => {
    const source = Array.isArray(branches) && branches.length > 0 ? branches : DEFAULT_BRANCHES;
    const filtered = source.filter((b) => b.isActive !== false);
    return filtered.length > 0 ? filtered : DEFAULT_BRANCHES;
  }, [branches]);

  const [selectedUsername, setSelectedUsername] = useState(
    selectableUsers[0]?.username || (serverMode === 'postgres' ? '' : 'admin')
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    initialBranchId || activeBranches[0]?.id || DEFAULT_BRANCH_ID
  );
  const [password, setPassword] = useState('');
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryUsername, setRecoveryUsername] = useState('');
  const [recoveryMessage, setRecoveryMessage] = useState('');

  // 2FA state
  const [step, setStep] = useState<'credentials' | '2fa'>('credentials');
  const [enteredCode, setEnteredCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaHint, setMfaHint] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [tempUser, setTempUser] = useState<User | null>(null);

  useEffect(() => {
    if (selectableUsers.length > 0 && !selectableUsers.some((u) => u.username === selectedUsername)) {
      setSelectedUsername(selectableUsers[0].username);
    }
  }, [selectableUsers, selectedUsername]);

  const selectedUserObj = useMemo(
    () => selectableUsers.find((u) => u.username === selectedUsername) || null,
    [selectableUsers, selectedUsername]
  );

  const allowedBranchesForSelectedUser = useMemo(() => {
    if (!selectedUserObj) return activeBranches;
    return getAllowedBranches(
      {
        role: selectedUserObj.role,
        permissions: 'permissions' in selectedUserObj ? (selectedUserObj as User).permissions : undefined,
        allowedBranches: selectedUserObj.allowedBranches,
      },
      activeBranches
    );
  }, [selectedUserObj, activeBranches]);

  useEffect(() => {
    if (allowedBranchesForSelectedUser.length === 0) return;
    const exists = allowedBranchesForSelectedUser.some((b) => b.id === selectedBranchId);
    if (!exists) {
      const preferred =
        (initialBranchId && allowedBranchesForSelectedUser.find((b) => b.id === initialBranchId)?.id) ||
        allowedBranchesForSelectedUser[0].id;
      setSelectedBranchId(preferred);
    }
  }, [allowedBranchesForSelectedUser, selectedBranchId, initialBranchId]);

  const finalizeAuthorizedLogin = (loggedInUser: User): boolean => {
    const allowedForActualUser = getAllowedBranches(loggedInUser, activeBranches);
    if (allowedForActualUser.length === 0) {
      setLoginError('برای این حساب کاربری هیچ شعبه فعالی مجاز نشده است. لطفاً با مدیر ارشد تماس بگیرید.');
      setMfaError('برای این حساب کاربری هیچ شعبه فعالی مجاز نشده است.');
      return false;
    }
    const targetBranch = canAccessBranch(loggedInUser, selectedBranchId) &&
      allowedForActualUser.some((b) => b.id === selectedBranchId)
      ? selectedBranchId
      : allowedForActualUser[0].id;
    onLoginSuccess(loggedInUser, targetBranch, serverMode);
    return true;
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setMfaHint('');

    if (postgresConnectionError && serverMode !== 'postgres') {
      setLoginError('اتصال به پایگاه داده PostgreSQL برقرار نیست. لطفاً ابتدا روی «تلاش مجدد اتصال» کلیک کنید.');
      return;
    }

    if (allowedBranchesForSelectedUser.length === 0) {
      setLoginError('برای این کاربر هیچ شعبه فعالی مجاز نشده است. لطفاً با مدیر ارشد تماس بگیرید.');
      return;
    }

    if (serverMode === 'postgres') {
      setIsSubmitting(true);
      try {
        const res = await loginWithPostgres(selectedUsername, password);
        if (res.ok && res.user) {
          finalizeAuthorizedLogin(res.user);
        } else if (res.requires2FA && res.user) {
          setTempUser(res.user);
          setStep('2fa');
        } else {
          setLoginError(res.error || 'نام کاربری یا رمز عبور اشتباه است.');
        }
      } catch {
        setLoginError('خطا در برقراری ارتباط با سرور احراز هویت PostgreSQL.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Local / Offline mode fallback
    const found = users.find((u) => {
      if (u.username !== selectedUsername) return false;
      const storedPw = String(u.password || '');
      if (storedPw === password) return true;
      if (/^\$2[aby]\$\d{2}\$/.test(storedPw)) {
        try {
          return bcrypt.compareSync(password, storedPw);
        } catch {
          return false;
        }
      }
      return false;
    });

    if (found) {
      if (found.is2FA) {
        setTempUser(found);
        setStep('2fa');
        setMfaHint(`کد تایید دو مرحله‌ای (حالت آفلاین): ${found.secretCode}`);
      } else {
        finalizeAuthorizedLogin(found);
      }
    } else {
      setLoginError('نام کاربری یا رمز عبور اشتباه است.');
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMfaError('');

    if (serverMode === 'postgres') {
      setIsSubmitting(true);
      try {
        const res = await loginWithPostgres(selectedUsername, password, enteredCode);
        if (res.ok && res.user) {
          finalizeAuthorizedLogin(res.user);
        } else {
          setMfaError(res.error || 'کد امنیتی دو مرحله‌ای وارد شده معتبر نمی‌باشد.');
        }
      } catch {
        setMfaError('خطا در ارتباط با سرور هنگام بررسی کد تایید.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (tempUser && enteredCode === tempUser.secretCode) {
      finalizeAuthorizedLogin(tempUser);
    } else {
      setMfaError('کد امنیتی دو مرحله‌ای وارد شده معتبر نمی‌باشد.');
    }
  };

  const handleRecovery = (e: React.FormEvent) => {
    e.preventDefault();
    if (serverMode === 'postgres') {
      setRecoveryMessage('در حالت اتصال به PostgreSQL، برای بازنشانی رمز عبور با مدیر ارشد سیستم تماس بگیرید.');
      return;
    }
    const found = users.find((u) => u.username === recoveryUsername);
    if (found) {
      setRecoveryMessage(`رمز عبور شما: "${found.password}" می‌باشد. رمز امنیتی دو مرحله‌ای شما: "${found.secretCode}" است.`);
    } else {
      setRecoveryMessage('کاربری با این شناسه یافت نشد.');
    }
  };

  if (showRecovery) {
    return (
      <div className="min-h-screen bg-[#e8eef5] dark:bg-[#09090b] text-slate-900 dark:text-[#fafafa] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 font-sans relative" dir="rtl">
        <div className="absolute top-4 left-4">
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            title={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
            aria-label={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
          >
            {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-600" />}
            <span>{isDark ? 'تم روشن' : 'تم تیره'}</span>
          </button>
        </div>

        <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
          <div className="mx-auto mb-3 h-14 w-14 rounded-2xl bg-[#F7F1E7] dark:bg-[#493126] border border-[#D7C5B0] dark:border-[#B98250]/40 flex items-center justify-center shadow-sm">
            <GattanBrandMark size={38} variant={isDark ? 'dark' : 'light'} />
          </div>
          <div className="flex justify-center text-emerald-600 dark:text-emerald-500 font-bold text-3xl">سامانه جامع گاتان</div>
          <h2 className="mt-6 text-center text-xl font-bold text-slate-900 dark:text-zinc-100 tracking-tight">بازیابی رمز عبور و دسترسی دو مرحله‌ای</h2>
        </div>

        <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
          <div className="glass-card py-8 px-6 shadow-xl dark:shadow-2xl rounded-3xl sm:px-10">
            <form onSubmit={handleRecovery} className="space-y-6">
              <div>
                <label className="block text-xs font-semibold text-zinc-400 mb-2">نام کاربری متقاضی را وارد کنید</label>
                <div className="mt-1">
                  <input
                    type="text"
                    required
                    value={recoveryUsername}
                    onChange={(e) => setRecoveryUsername(e.target.value)}
                    placeholder="مانند admin یا acc"
                    className="block w-full px-4 py-3 bg-zinc-900/60 border border-zinc-800 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 rounded-xl text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-all"
                  />
                </div>
              </div>

              {recoveryMessage && (
                <div className="p-3 bg-emerald-500/10 rounded-xl text-emerald-400 text-xs border border-emerald-500/20 leading-relaxed">
                  {recoveryMessage}
                </div>
              )}

              <div className="flex gap-3">
                <button
                  type="submit"
                  className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-lg text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
                >
                  تایید و بازیابی اطلاعات
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowRecovery(false);
                    setRecoveryMessage('');
                  }}
                  className="w-full flex justify-center py-3 px-4 border border-zinc-800 rounded-xl text-xs font-bold text-zinc-300 bg-zinc-900 hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  بازگشت به صفحه ورود
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#e8eef5] dark:bg-[#09090b] text-slate-900 dark:text-[#fafafa] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8 font-sans relative" dir="rtl">
      <div className="absolute top-4 left-4 flex items-center gap-2">
        <PWAInstallButton compact />
        <button
          type="button"
          onClick={toggleTheme}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
          title={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
          aria-label={isDark ? 'تغییر به تم روشن' : 'تغییر به تم تیره'}
        >
          {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-600" />}
          <span>{isDark ? 'تم روشن' : 'تم تیره'}</span>
        </button>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center">
        <div className="mx-auto mb-4 h-16 w-16 rounded-2xl bg-[#F7F1E7] dark:bg-[#493126] border border-[#D7C5B0] dark:border-[#B98250]/40 flex items-center justify-center shadow-sm">
          <GattanBrandMark size={44} variant={isDark ? 'dark' : 'light'} />
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold border mb-4 font-mono select-none ${
            postgresConnectionError && serverMode !== 'postgres'
              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/25'
              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
          }`}
        >
          {serverMode === 'postgres' ? (
            <>
              <Server className="h-3 w-3" /> ● POSTGRESQL_SHARED_SERVER
            </>
          ) : postgresConnectionError ? (
            <>
              <AlertTriangle className="h-3 w-3" /> ● POSTGRESQL_DISCONNECTED
            </>
          ) : (
            '● SYSTEM_LOCAL_OFFLINE_ACTIVE'
          )}
        </span>
        <h1 className="text-3xl font-extrabold text-slate-900 dark:text-[#fafafa] tracking-tight">سامانه جامع گاتان</h1>
        <p className="mt-2 text-xs text-slate-600 dark:text-zinc-400">
          پنل پرسنلی یکپارچه انبارداری، مدیریت قیمت تمام شده، خرید و سفارش کالا
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="glass-card py-8 px-6 shadow-xl dark:shadow-2xl rounded-3xl sm:px-10">
          {loadingState?.active ? (
            <div className="space-y-6" role="status" aria-live="polite">
              {/* Authenticated Identity & Progress Header */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`h-11 w-11 rounded-2xl shrink-0 flex items-center justify-center border transition-colors duration-200 ${
                      loadingState.error
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400'
                        : loadingState.progress >= 100
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-400'
                        : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {loadingState.error ? (
                      <AlertTriangle className="h-5 w-5" />
                    ) : loadingState.progress >= 100 ? (
                      <CheckCircle2 className="h-5 w-5" />
                    ) : (
                      <Database className="h-5 w-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm font-extrabold text-slate-900 dark:text-zinc-100 truncate">
                      {loadingState.error
                        ? 'خطا در بارگذاری پایگاه داده'
                        : loadingState.progress >= 100
                        ? 'پایگاه داده آماده شد'
                        : 'در حال بارگذاری پایگاه داده'}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-zinc-400 truncate mt-0.5">
                      <span>{loadingState.userFullName}</span>
                      <span className="mx-1.5 text-slate-400 dark:text-zinc-600">·</span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {loadingState.branchName}
                      </span>
                    </p>
                  </div>
                </div>

                <div
                  className={`text-xl font-black tabular-nums shrink-0 ${
                    loadingState.error
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {toPersianDigits(Math.max(0, Math.min(100, Math.round(loadingState.progress))))}٪
                </div>
              </div>

              {/* Compositor-Accelerated Progress Bar */}
              <div className="space-y-2">
                <div
                  className="h-2 w-full rounded-full bg-slate-200/90 dark:bg-zinc-800 overflow-hidden"
                  role="progressbar"
                  aria-valuenow={Math.round(loadingState.progress)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className={`h-full w-full rounded-full origin-right transition-transform duration-300 ease-out ${
                      loadingState.error
                        ? 'bg-rose-500'
                        : 'bg-gradient-to-l from-emerald-500 via-emerald-500 to-teal-500'
                    }`}
                    style={{
                      transform: `scaleX(${Math.max(0.04, Math.min(1, loadingState.progress / 100))})`,
                    }}
                  />
                </div>
              </div>

              {/* Multi-Stage Database Loading Checklist */}
              <ol className="space-y-2" aria-label="مراحل بارگذاری پایگاه داده">
                {loadingState.steps.map((s) => {
                  const isActive = s.status === 'active';
                  const isDone = s.status === 'done';
                  const isErr = s.status === 'error';
                  return (
                    <li
                      key={s.id}
                      className={`flex items-start gap-3 px-3.5 py-2.5 rounded-xl border transition-colors duration-200 ${
                        isErr
                          ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-200 dark:border-rose-500/30'
                          : isActive
                          ? 'bg-emerald-50/90 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30'
                          : isDone
                          ? 'bg-slate-50/80 dark:bg-zinc-900/50 border-slate-200/70 dark:border-zinc-800/80'
                          : 'bg-transparent border-transparent'
                      }`}
                    >
                      <div className="mt-0.5 shrink-0">
                        {isDone ? (
                          <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
                        ) : isActive ? (
                          <Loader2 className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400 animate-spin" />
                        ) : isErr ? (
                          <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400" />
                        ) : (
                          <Circle className="h-4.5 w-4.5 text-slate-300 dark:text-zinc-700" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs leading-5 ${
                              isErr
                                ? 'font-bold text-rose-700 dark:text-rose-300'
                                : isActive
                                ? 'font-bold text-slate-900 dark:text-zinc-50'
                                : isDone
                                ? 'font-semibold text-slate-700 dark:text-zinc-300'
                                : 'font-medium text-slate-400 dark:text-zinc-500'
                            }`}
                          >
                            {s.label}
                          </span>
                          {isDone && (
                            <span className="text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                              انجام شد
                            </span>
                          )}
                          {isActive && (
                            <span className="text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300 shrink-0">
                              در حال اجرا
                            </span>
                          )}
                          {isErr && (
                            <span className="text-[10.5px] font-semibold text-rose-600 dark:text-rose-400 shrink-0">
                              خطا
                            </span>
                          )}
                        </div>
                        {s.detail && (isActive || isDone || isErr) && (
                          <p
                            className={`text-[11px] leading-5 mt-0.5 truncate ${
                              isErr
                                ? 'text-rose-600 dark:text-rose-300/90'
                                : 'text-slate-500 dark:text-zinc-400'
                            }`}
                          >
                            {s.detail}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>

              {/* Error Recovery or Live Stage Footer */}
              {loadingState.error ? (
                <div className="space-y-3 pt-1">
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                    {loadingState.error}
                  </div>
                  <div className="flex flex-col gap-2">
                    {loadingState.onRetry && (
                      <button
                        type="button"
                        onClick={loadingState.onRetry}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>تلاش مجدد برای بارگذاری پایگاه داده</span>
                      </button>
                    )}
                    <div className="flex items-center gap-2">
                      {loadingState.canContinueOffline && loadingState.onContinueOffline && (
                        <button
                          type="button"
                          onClick={loadingState.onContinueOffline}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                        >
                          <HardDrive className="h-3.5 w-3.5" />
                          <span>ورود با حافظه محلی</span>
                        </button>
                      )}
                      {loadingState.onCancel && (
                        <button
                          type="button"
                          onClick={loadingState.onCancel}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold border border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 bg-transparent hover:bg-slate-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
                        >
                          <ArrowRight className="h-3.5 w-3.5" />
                          <span>بازگشت به ورود</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="pt-3 border-t border-slate-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                  <span className="truncate">{loadingState.statusLine}</span>
                  <span className="inline-flex items-center gap-1 shrink-0 font-semibold text-slate-600 dark:text-zinc-300">
                    {loadingState.serverMode === 'postgres' ? (
                      <>
                        <Server className="h-3 w-3 text-emerald-500" />
                        <span>PostgreSQL</span>
                      </>
                    ) : (
                      <>
                        <HardDrive className="h-3 w-3 text-amber-500" />
                        <span>حافظه محلی</span>
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>
          ) : step === 'credentials' ? (
            <form onSubmit={handleCredentialsSubmit} className="space-y-5">
              {postgresConnectionError && serverMode !== 'postgres' && (
                <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-right space-y-2.5">
                  <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-500" />
                    <div>
                      <p className="font-bold">اتصال به پایگاه داده PostgreSQL برقرار نشد</p>
                      <p className="mt-1 opacity-90">{postgresConnectionError}</p>
                    </div>
                  </div>
                  {onRetryPostgresConnection && (
                    <button
                      type="button"
                      onClick={onRetryPostgresConnection}
                      className="w-full inline-flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      تلاش مجدد برای اتصال به PostgreSQL
                    </button>
                  )}
                </div>
              )}
              <div>
                <label htmlFor="username-select" className="block text-xs font-semibold text-zinc-400 mb-2">کاربر سیستم</label>
                <div className="mt-1 relative">
                  {selectableUsers.length > 0 ? (
                    <select
                      id="username-select"
                      value={selectedUsername}
                      onChange={(e) => setSelectedUsername(e.target.value)}
                      className="block w-full pl-3 pr-10 py-3 text-sm bg-zinc-900/60 border border-zinc-800 rounded-xl text-zinc-100 focus:border-emerald-500 outline-none transition-all cursor-pointer"
                    >
                      {selectableUsers.map((u) => (
                        <option key={u.id || u.username} value={u.username} className="bg-zinc-950 text-zinc-150">
                          {u.fullName} ({u.role})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="username-select"
                      type="text"
                      required
                      value={selectedUsername}
                      onChange={(e) => setSelectedUsername(e.target.value)}
                      placeholder="نام کاربری (مثلا admin)"
                      className="block w-full px-4 py-3 text-sm bg-zinc-900/60 border border-zinc-800 rounded-xl text-zinc-100 focus:border-emerald-500 outline-none transition-all"
                      dir="ltr"
                    />
                  )}
                  <UserCheck className="absolute left-3 top-3.5 h-4 w-4 text-zinc-500 pointer-events-none" />
                </div>
              </div>

              <div>
                <label htmlFor="branch-select" className="block text-xs font-semibold text-zinc-400 mb-2">انتخاب شعبه</label>
                <div className="mt-1 relative">
                  {allowedBranchesForSelectedUser.length > 0 ? (
                    <select
                      id="branch-select"
                      value={selectedBranchId}
                      onChange={(e) => setSelectedBranchId(e.target.value)}
                      disabled={allowedBranchesForSelectedUser.length === 1}
                      className="block w-full pl-3 pr-10 py-3 text-sm bg-zinc-900/60 border border-zinc-800 rounded-xl text-zinc-100 focus:border-emerald-500 outline-none transition-all cursor-pointer disabled:opacity-80 disabled:cursor-default"
                    >
                      {allowedBranchesForSelectedUser.map((b) => (
                        <option key={b.id} value={b.id} className="bg-zinc-950 text-zinc-100">
                          {b.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="px-4 py-3 text-xs bg-rose-950/30 border border-rose-500/30 rounded-xl text-rose-300">
                      شعبه‌ای برای این کاربر مجاز نشده است.
                    </div>
                  )}
                  <Building2 className="absolute left-3 top-3.5 h-4 w-4 text-emerald-500/80 pointer-events-none" />
                </div>
              </div>

              <div>
                <label htmlFor="password-input" className="block text-xs font-semibold text-zinc-400 mb-2">کلید عبور</label>
                <div className="mt-1 relative">
                  <input
                    id="password-input"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="رمز ورود"
                    className="block w-full px-4 py-3 bg-zinc-900/60 border border-zinc-800 rounded-xl text-sm text-zinc-100 placeholder-zinc-650 focus:border-emerald-500 outline-none transition-all"
                  />
                  <KeyRound className="absolute left-3 top-3.5 h-4 w-4 text-zinc-500 pointer-events-none" />
                </div>
              </div>

              {loginError && (
                <div className="flex items-center gap-2 p-3 text-xs bg-red-950/40 text-red-450 border border-red-500/20 rounded-xl">
                  <ShieldAlert className="h-4 w-4 flex-shrink-0 text-red-500" />
                  <span>{loginError}</span>
                </div>
              )}

              {serverMode === 'local' && (
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => setShowRecovery(true)}
                    className="font-semibold text-emerald-400 hover:text-emerald-350 transition-colors"
                  >
                    بازیابی رمز عبور و تست‌های امنیتی؟
                  </button>
                </div>
              )}

              <div>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full flex justify-center items-center gap-2 py-3 px-4 border border-transparent rounded-xl shadow-lg text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-all duration-200 cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <LogIn className="h-4.5 w-4.5" />}
                  {isSubmitting ? 'در حال احراز هویت...' : 'ورود امن به سامانه'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleMfaSubmit} className="space-y-6">
              <div className="text-center">
                <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-emerald-500/10 text-emerald-400 mb-3 border border-emerald-500/20">
                  <Smartphone className="h-6 w-6" />
                </div>
                <h3 className="text-base font-bold text-zinc-100">احراز خط دوم تایید دو مرحله‌ای (MFA)</h3>
                <p className="text-xs text-zinc-405 mt-2 leading-relaxed">
                  کد تایید {toPersianDigits(6)} رقمی حساب خود را در کادر زیر وارد نمایید.
                </p>
              </div>

              {mfaHint && (
                <div className="p-2.5 rounded-xl bg-emerald-950/30 border border-emerald-800/40 text-emerald-300 text-xs text-center font-mono">
                  {mfaHint}
                </div>
              )}

              <div>
                <label htmlFor="mfa-code-input" className="block text-xs font-semibold text-zinc-400 mb-2 text-center">کد احراز امنیتی</label>
                <div className="mt-2 text-center">
                  <input
                    id="mfa-code-input"
                    type="text"
                    required
                    maxLength={6}
                    value={enteredCode}
                    onChange={(e) => setEnteredCode(e.target.value)}
                    placeholder="------"
                    className="block w-40 mx-auto px-3 py-3 text-center text-xl font-mono border border-zinc-850 rounded-xl focus:border-emerald-500 bg-zinc-900/65 text-zinc-100 tracking-widest outline-none transition-all"
                  />
                </div>
              </div>

              {mfaError && (
                <div className="flex items-center gap-2 p-3 text-xs bg-red-950/40 text-red-400 border border-red-500/20 rounded-xl">
                  <ShieldAlert className="h-4 w-4 flex-shrink-0 text-red-500" />
                  <span>{mfaError}</span>
                </div>
              )}

              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-lg text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 transition-colors cursor-pointer"
                >
                  بررسی و ورود
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('credentials');
                    setEnteredCode('');
                    setTempUser(null);
                  }}
                  className="w-full flex justify-center py-3 px-4 border border-zinc-800 rounded-xl text-xs font-bold text-zinc-300 bg-zinc-900 hover:bg-zinc-805 transition-colors cursor-pointer"
                >
                  لغو
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      <PWAMobileInstallBanner
        variant="erp"
        appName="اپلیکیشن گاتان ERP"
        storageKey="gatan_erp_pwa_banner_v1"
      />
    </div>
  );
}
