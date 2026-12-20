/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Customer SMS OTP Login / Registration, Jalali Birthday Profile,
 * Saved Map Addresses, and Personal Order History Modal for Gatan Online Store.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Gift,
  Loader2,
  LogOut,
  MapPin,
  Package,
  Phone,
  Plus,
  ShieldCheck,
  Trash2,
  User,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatMoneyFa,
  toFaDigits,
  type CurrencyDisplayMode as CurrencyMode,
} from '../shared/currency';
import {
  ORDER_STATUS_LABELS,
  getMissingCustomerProfileFields,
  isValidIranianMobile,
  normalizeIranianMobile,
  type CustomerProfileMissingField,
  type OnlineOrderRecord,
  type ShopCustomerAddress,
  type ShopCustomerProfile,
} from '../shared/onlineStore';
import {
  fetchShopCustomerOrdersApi,
  logoutShopCustomerApi,
  requestCustomerOtpApi,
  updateShopCustomerProfileApi,
  verifyCustomerOtpApi,
} from '../services/onlineStoreService';
import { fetchCustomerWalletApi } from '../services/cashbackWalletService';
import {
  WALLET_LEDGER_TYPE_LABELS_FA,
  WALLET_SOURCE_CHANNEL_LABELS_FA,
  formatIranJalaliDateTime,
  type CustomerWalletSummaryPayload,
} from '../shared/cashbackWallet';
import { LocationMapPicker } from './LocationMapPicker';

const JALALI_MONTHS = [
  { value: '01', label: 'فروردین' },
  { value: '02', label: 'اردیبهشت' },
  { value: '03', label: 'خرداد' },
  { value: '04', label: 'تیر' },
  { value: '05', label: 'مرداد' },
  { value: '06', label: 'شهریور' },
  { value: '07', label: 'مهر' },
  { value: '08', label: 'آبان' },
  { value: '09', label: 'آذر' },
  { value: '10', label: 'دی' },
  { value: '11', label: 'بهمن' },
  { value: '12', label: 'اسفند' },
];

function splitJalali(raw: string | undefined): { y: string; m: string; d: string } {
  const clean = String(raw || '').trim();
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(clean);
  if (!match) return { y: '', m: '', d: '' };
  return {
    y: match[1],
    m: match[2].padStart(2, '0'),
    d: match[3].padStart(2, '0'),
  };
}

function joinJalali(y: string, m: string, d: string): string {
  if (!y || !m || !d) return '';
  return `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
}

interface ShopCustomerAccountModalProps {
  open: boolean;
  onClose: () => void;
  customer: ShopCustomerProfile | null;
  branchId?: string;
  currencyMode?: CurrencyMode;
  reasonBanner?: string | null;
  activeBranchCoords?: { lat: number; lng: number; name?: string } | null;
  onAuthChange: (customer: ShopCustomerProfile | null) => void;
  onSelectAddressForCheckout?: (addr: ShopCustomerAddress) => void;
  onTrackOrder?: (order: OnlineOrderRecord) => void;
}

export const ShopCustomerAccountModal: React.FC<ShopCustomerAccountModalProps> = ({
  open,
  onClose,
  customer,
  branchId,
  currencyMode = 'toman' as CurrencyMode,
  reasonBanner,
  activeBranchCoords,
  onAuthChange,
  onSelectAddressForCheckout,
  onTrackOrder,
}) => {
  // Auth flow state (when guest OR finishing first-time registration)
  const [authStep, setAuthStep] = useState<'mobile' | 'otp' | 'complete_profile'>('mobile');
  const [mobileInput, setMobileInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [demoOtpCode, setDemoOtpCode] = useState<string | null>(null);
  const [smsMode, setSmsMode] = useState<'live_sms' | 'test_unconfigured' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isExistingMobile, setIsExistingMobile] = useState(false);
  const [pendingMissingFields, setPendingMissingFields] = useState<CustomerProfileMissingField[]>([]);

  // Profile fields
  const [fullName, setFullName] = useState('');
  const [gender, setGender] = useState<'مرد' | 'زن' | ''>('');
  const [bYear, setBYear] = useState('');
  const [bMonth, setBMonth] = useState('');
  const [bDay, setBDay] = useState('');
  const [marketingOptIn, setMarketingOptIn] = useState(true);

  // Account tabs (when logged in and profile complete)
  const [accountTab, setAccountTab] = useState<'profile' | 'wallet' | 'addresses' | 'orders'>('profile');
  const [myOrders, setMyOrders] = useState<OnlineOrderRecord[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [walletSummary, setWalletSummary] = useState<CustomerWalletSummaryPayload | null>(null);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  // Add new saved address form
  const [addingAddr, setAddingAddr] = useState(false);
  const [newAddrLabel, setNewAddrLabel] = useState('منزل');
  const [newAddrText, setNewAddrText] = useState('');
  const [newAddrPlaque, setNewAddrPlaque] = useState('');
  const [newAddrUnit, setNewAddrUnit] = useState('');
  const [newAddrLat, setNewAddrLat] = useState<number | null>(null);
  const [newAddrLng, setNewAddrLng] = useState<number | null>(null);

  const jalaliYears = useMemo(() => {
    const arr: string[] = [];
    for (let y = 1396; y >= 1320; y--) arr.push(String(y));
    return arr;
  }, []);

  const jalaliDays = useMemo(() => {
    const max = Number(bMonth) >= 7 ? 30 : 31;
    return Array.from({ length: max }, (_, i) => String(i + 1).padStart(2, '0'));
  }, [bMonth]);

  // Sync profile fields when customer prop updates
  useEffect(() => {
    if (customer) {
      setFullName(customer.fullName || '');
      setGender(customer.gender === 'مرد' || customer.gender === 'زن' ? customer.gender : '');
      const parts = splitJalali(customer.birthdayJalali);
      setBYear(parts.y);
      setBMonth(parts.m);
      setBDay(parts.d);
      setMarketingOptIn(customer.marketingSmsOptIn);
      const missing = getMissingCustomerProfileFields(customer);
      if (missing.length > 0) {
        setPendingMissingFields(missing);
        setAuthStep('complete_profile');
      } else {
        setPendingMissingFields([]);
      }
    } else {
      setAuthStep('mobile');
      setIsExistingMobile(false);
      setPendingMissingFields([]);
    }
  }, [customer, open]);

  // Cooldown countdown
  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = window.setInterval(() => {
      setOtpCooldown((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [otpCooldown]);

  // Load personal orders when orders tab is active
  useEffect(() => {
    if (!open || !customer || accountTab !== 'orders') return;
    setLoadingOrders(true);
    fetchShopCustomerOrdersApi(branchId)
      .then((res) => setMyOrders(res.orders || []))
      .catch(() => setMyOrders([]))
      .finally(() => setLoadingOrders(false));
  }, [open, customer, accountTab, branchId]);

  // Load wallet summary when wallet tab is active (and refresh on modal open)
  useEffect(() => {
    if (!open || !customer || accountTab !== 'wallet') return;
    setLoadingWallet(true);
    setWalletError(null);
    fetchCustomerWalletApi(branchId)
      .then((w) => setWalletSummary(w))
      .catch((err: any) => setWalletError(err?.message || 'خطا در دریافت اطلاعات کیف پول'))
      .finally(() => setLoadingWallet(false));
  }, [open, customer, accountTab, branchId]);

  const activeMissingFields: CustomerProfileMissingField[] = useMemo(() => {
    if (pendingMissingFields.length > 0) return pendingMissingFields;
    return getMissingCustomerProfileFields(customer);
  }, [pendingMissingFields, customer]);

  const isLoggedInComplete = Boolean(
    customer && getMissingCustomerProfileFields(customer).length === 0 && authStep !== 'complete_profile'
  );

  const handleRequestOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    const norm = normalizeIranianMobile(mobileInput);
    if (!isValidIranianMobile(norm)) {
      setError('لطفاً شماره موبایل معتبر وارد کنید (مثال: 09123456789).');
      return;
    }
    setBusy(true);
    try {
      const res = await requestCustomerOtpApi({ mobile: norm, branchId });
      setMobileInput(res.mobile);
      setOtpCooldown(res.cooldownSeconds || 45);
      setSmsMode(res.smsMode);
      setDemoOtpCode(res.demoOtpCode || null);
      setIsExistingMobile(Boolean(res.isExistingCustomer));
      setOtpInput('');
      setAuthStep('otp');
    } catch (err: any) {
      setError(err?.message || 'خطا در ارسال کد تأیید پیامکی');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanCode = otpInput
      .trim()
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setError('کد تأیید پیامکی باید ۶ رقم باشد.');
      return;
    }
    setBusy(true);
    try {
      const res = await verifyCustomerOtpApi({
        mobile: mobileInput,
        code: cleanCode,
        defaultBranchId: branchId,
      });
      onAuthChange(res.customer);
      setDemoOtpCode(null);
      const missing =
        Array.isArray(res.missingProfileFields) && res.missingProfileFields.length > 0
          ? res.missingProfileFields
          : getMissingCustomerProfileFields(res.customer);
      // Customers with complete profile (name + gender + birthday) sign straight into the store without any extra form
      if (res.needsProfileCompletion || missing.length > 0) {
        setFullName(res.customer.fullName || '');
        setGender(res.customer.gender === 'مرد' || res.customer.gender === 'زن' ? res.customer.gender : '');
        const parts = splitJalali(res.customer.birthdayJalali);
        setBYear(parts.y);
        setBMonth(parts.m);
        setBDay(parts.d);
        setPendingMissingFields(missing);
        setAuthStep('complete_profile');
      } else {
        setPendingMissingFields([]);
        onClose();
      }
    } catch (err: any) {
      setError(err?.message || 'کد تأیید نامعتبر است.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent, closeAfter = false) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    const requiredFields: CustomerProfileMissingField[] = closeAfter
      ? activeMissingFields
      : ['fullName'];

    const resolvedName = (fullName.trim() || customer?.fullName?.trim() || '');
    const resolvedGender =
      gender || (customer?.gender === 'مرد' || customer?.gender === 'زن' ? customer.gender : '');
    const birthdayJalali = joinJalali(bYear, bMonth, bDay) || customer?.birthdayJalali || '';

    if (requiredFields.includes('fullName') && resolvedName.length < 2) {
      setError('لطفاً نام و نام خانوادگی خود را وارد کنید.');
      return;
    }
    if (requiredFields.includes('gender') && !resolvedGender) {
      setError('لطفاً جنسیت خود را انتخاب کنید.');
      return;
    }
    if (requiredFields.includes('birthdayJalali') && !birthdayJalali) {
      setError('لطفاً تاریخ تولد خود را (روز، ماه و سال شمسی) انتخاب کنید.');
      return;
    }
    setBusy(true);
    try {
      const res = await updateShopCustomerProfileApi({
        ...(resolvedName.length >= 2 ? { fullName: resolvedName } : {}),
        ...(resolvedGender ? { gender: resolvedGender } : {}),
        ...(birthdayJalali ? { birthdayJalali } : {}),
        defaultBranchId: branchId,
        marketingSmsOptIn: marketingOptIn,
        branchId,
      });
      onAuthChange(res.customer);
      if (closeAfter) {
        setPendingMissingFields([]);
        setAuthStep('mobile');
        onClose();
      } else {
        setSuccessMsg('اطلاعات پروفایل شما با موفقیت ذخیره شد.');
      }
    } catch (err: any) {
      setError(err?.message || 'خطا در ذخیره اطلاعات پروفایل');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNewAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customer) return;
    setError(null);
    if (newAddrLat === null || newAddrLng === null) {
      setError('لطفاً موقعیت دقیق آدرس را روی نقشه انتخاب کنید.');
      return;
    }
    if (newAddrText.trim().length < 5) {
      setError('لطفاً نشانی متنی را تکمیل کنید.');
      return;
    }
    setBusy(true);
    try {
      const newAddr: ShopCustomerAddress = {
        id: `caddr-${Date.now()}`,
        label: newAddrLabel.trim() || 'منزل',
        address: newAddrText.trim(),
        plaque: newAddrPlaque.trim() || undefined,
        unit: newAddrUnit.trim() || undefined,
        lat: newAddrLat,
        lng: newAddrLng,
        isDefault: customer.savedAddresses.length === 0,
      };
      const nextList = [...customer.savedAddresses, newAddr];
      const res = await updateShopCustomerProfileApi({
        savedAddresses: nextList,
        branchId,
      });
      onAuthChange(res.customer);
      setAddingAddr(false);
      setNewAddrText('');
      setNewAddrPlaque('');
      setNewAddrUnit('');
      setNewAddrLat(null);
      setNewAddrLng(null);
      setSuccessMsg('آدرس جدید روی نقشه ذخیره شد.');
    } catch (err: any) {
      setError(err?.message || 'خطا در ذخیره آدرس');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteAddress = async (addrId: string) => {
    if (!customer) return;
    setBusy(true);
    try {
      const nextList = customer.savedAddresses.filter((a) => a.id !== addrId);
      const res = await updateShopCustomerProfileApi({ savedAddresses: nextList, branchId });
      onAuthChange(res.customer);
    } catch (err: any) {
      setError(err?.message || 'خطا در حذف آدرس');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    await logoutShopCustomerApi();
    onAuthChange(null);
    setBusy(false);
    setAuthStep('mobile');
    onClose();
  };

  const modalNode = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="shop-account-backdrop"
          dir="rtl"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[230] flex items-end sm:items-center justify-center bg-[#1A110C]/60 backdrop-blur-sm p-0 sm:p-4"
          onClick={onClose}
        >
          <motion.div
            key="shop-account-sheet"
            initial={{ opacity: 0, y: 36, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 380, damping: 34 }}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-[28px] sm:rounded-[26px] bg-[#FCF8F2] border border-[#E6D7C4] text-[#24160F] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Drag Handle */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <span className="w-10 h-1 rounded-full bg-[#D8C7B2]" aria-hidden="true" />
            </div>
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[#FCF8F2]/95 backdrop-blur border-b border-[#EADCC9]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-[#24160F] text-[#FAF4EC] flex items-center justify-center">
              <User className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black">
                {isLoggedInComplete
                  ? customer?.fullName
                  : authStep === 'complete_profile'
                  ? 'تکمیل ثبت‌نام در گاتان'
                  : 'ورود / عضویت مشتریان گاتان'}
              </h3>
              <p className="text-[11px] text-[#7D6553]">
                {isLoggedInComplete
                  ? `شماره تأییدشده: ${customer?.mobile}`
                  : 'تأیید سریع پیامکی برای ثبت سفارش و باشگاه مشتریان'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-[#EFE4D5] flex items-center justify-center text-[#5A4333] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {reasonBanner && !isLoggedInComplete && (
            <div className="rounded-2xl bg-[#F5E9D7] border border-[#DFC4A0] px-4 py-3 text-xs text-[#54321B] font-medium flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-[#9B5E2D]" />
              <span>{reasonBanner}</span>
            </div>
          )}

          {error && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 px-4 py-2.5 text-xs text-rose-800 font-medium">
              {error}
            </div>
          )}
          {successMsg && (
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 font-medium flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* ==================== GUEST FLOW ==================== */}
          {!isLoggedInComplete && authStep === 'mobile' && (
            <form onSubmit={handleRequestOtp} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-[#3D271A]">شماره موبایل خود را وارد کنید</label>
                <div className="relative">
                  <input
                    type="tel"
                    dir="ltr"
                    required
                    autoFocus
                    value={mobileInput}
                    onChange={(e) => setMobileInput(e.target.value)}
                    placeholder="09123456789"
                    className="w-full rounded-2xl border border-[#DFCBB3] bg-white px-4 py-3.5 text-left text-base font-mono tracking-wider text-[#24160F] focus:outline-none focus:border-[#9E6434]"
                  />
                  <Phone className="w-4 h-4 text-[#9B7E68] absolute right-3.5 top-1/2 -translate-y-1/2" />
                </div>
                <p className="text-[11px] text-[#7D6553]">
                  کد تأیید ۶ رقمی جهت ورود امن و ذخیره سفارش‌ها و آدرس‌های شما ارسال می‌شود.
                </p>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-2xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] py-3.5 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>دریافت کد تأیید پیامکی</span>
              </button>
            </form>
          )}

          {!isLoggedInComplete && authStep === 'otp' && (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="rounded-2xl bg-[#F6EDE0] border border-[#E5D3BC] px-4 py-3 text-xs text-[#4C311E] space-y-1">
                <div className="flex items-center justify-between">
                  <span>
                    کد تأیید به شماره <strong dir="ltr">{mobileInput}</strong> ارسال شد.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStep('mobile');
                      setError(null);
                    }}
                    className="text-[#9E6434] underline font-bold cursor-pointer"
                  >
                    ویرایش شماره
                  </button>
                </div>
                {isExistingMobile && (
                  <p className="text-[11px] text-emerald-800 font-bold pt-1">
                    این شماره قبلاً ثبت شده است؛ پس از ورود کد پیامکی مستقیماً وارد حساب کاربری خود می‌شوید.
                  </p>
                )}
                {smsMode === 'test_unconfigured' && demoOtpCode && (
                  <div className="mt-2 pt-2 border-t border-[#DFC8AB] flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#7A4B24]">
                      حالت تست (پنل پیامک هنوز متصل نشده): کد شما{' '}
                      <strong className="font-mono text-sm text-[#24160F] tracking-widest">
                        {demoOtpCode}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setOtpInput(demoOtpCode)}
                      className="rounded-lg bg-[#24160F] text-[#FAF5EE] px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                    >
                      درج خودکار
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-[#3D271A]">کد تأیید ۶ رقمی</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  dir="ltr"
                  required
                  autoFocus
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value)}
                  placeholder="• • • • • •"
                  className="w-full rounded-2xl border border-[#DFCBB3] bg-white px-4 py-3.5 text-center text-xl font-mono tracking-[0.55em] text-[#24160F] focus:outline-none focus:border-[#9E6434]"
                />
              </div>

              <div className="flex items-center justify-between text-xs text-[#7D6553]">
                {otpCooldown > 0 ? (
                  <span>ارسال مجدد کد تا {toFaDigits(otpCooldown)} ثانیه دیگر</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleRequestOtp()}
                    disabled={busy}
                    className="text-[#9E6434] font-bold hover:underline cursor-pointer"
                  >
                    ارسال مجدد کد تأیید
                  </button>
                )}
                <span>اعتبار کد: ۵ دقیقه</span>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-2xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] py-3.5 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>تأیید شماره موبایل و ادامه</span>
              </button>
            </form>
          )}

          {!isLoggedInComplete && authStep === 'complete_profile' && (
            <form onSubmit={(e) => void handleSaveProfile(e, true)} className="space-y-4">
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>
                  {activeMissingFields.length < 3
                    ? `${customer?.fullName ? `${customer.fullName} عزیز، ` : ''}شماره موبایل شما تأیید شد. برای تکمیل حساب کاربری فقط موارد باقی‌مانده زیر را وارد کنید:`
                    : 'شماره موبایل شما تأیید شد. برای تکمیل ثبت‌نام مشخصات زیر را وارد کنید:'}
                </span>
              </div>

              {activeMissingFields.includes('fullName') && (
                <div>
                  <label className="block text-xs font-bold mb-1.5">نام و نام خانوادگی *</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="مثلاً: سارا محمدی"
                    className="w-full rounded-2xl border border-[#DFCBB3] bg-white px-4 py-3 text-sm focus:outline-none focus:border-[#9E6434]"
                  />
                </div>
              )}

              {activeMissingFields.includes('gender') && (
                <div>
                  <label className="block text-xs font-bold mb-1.5">جنسیت *</label>
                  <div className="grid grid-cols-2 gap-2.5">
                    {([
                      { value: 'زن', label: 'خانم' },
                      { value: 'مرد', label: 'آقا' },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setGender(opt.value)}
                        className={`rounded-2xl border py-2.5 text-xs font-bold transition-all cursor-pointer ${
                          gender === opt.value
                            ? 'bg-[#24160F] text-[#FAF5EE] border-[#24160F]'
                            : 'bg-white text-[#4C311E] border-[#DFCBB3] hover:border-[#9E6434]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activeMissingFields.includes('birthdayJalali') && (
                <div>
                  <label className="block text-xs font-bold mb-1.5 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[#9E6434]" />
                    <span>تاریخ تولد (شمسی) *</span>
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      required
                      value={bDay}
                      onChange={(e) => setBDay(e.target.value)}
                      className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2.5 text-xs focus:outline-none focus:border-[#9E6434]"
                    >
                      <option value="">روز</option>
                      {jalaliDays.map((d) => (
                        <option key={d} value={d}>
                          {toFaDigits(d)}
                        </option>
                      ))}
                    </select>
                    <select
                      required
                      value={bMonth}
                      onChange={(e) => setBMonth(e.target.value)}
                      className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2.5 text-xs focus:outline-none focus:border-[#9E6434]"
                    >
                      <option value="">ماه</option>
                      {JALALI_MONTHS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <select
                      required
                      value={bYear}
                      onChange={(e) => setBYear(e.target.value)}
                      className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2.5 text-xs focus:outline-none focus:border-[#9E6434]"
                    >
                      <option value="">سال</option>
                      {jalaliYears.map((y) => (
                        <option key={y} value={y}>
                          {toFaDigits(y)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[11px] text-[#7D6553] mt-1">
                    برای هدیه تولد و امتیازهای ویژه باشگاه مشتریان گاتان ثبت می‌شود.
                  </p>
                </div>
              )}

              {activeMissingFields.length === 3 && (
                <label className="flex items-start gap-2.5 text-xs text-[#5A4435] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={marketingOptIn}
                    onChange={(e) => setMarketingOptIn(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>اطلاع‌رسانی تخفیف‌ها، هدایای تولد و محصولات تازه گاتان از طریق پیامک</span>
                </label>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-2xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] py-3.5 text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {activeMissingFields.length < 3
                    ? 'ذخیره اطلاعات و ورود به فروشگاه'
                    : 'تکمیل ثبت‌نام و ورود به فروشگاه'}
                </span>
              </button>
            </form>
          )}

          {/* ==================== LOGGED-IN ACCOUNT TABS ==================== */}
          {isLoggedInComplete && customer && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-2xl bg-[#F2E7D8] p-1">
                {[
                  { id: 'profile', label: 'پروفایل من', icon: User },
                  { id: 'wallet', label: 'کیف پول', icon: Wallet },
                  { id: 'addresses', label: `آدرس‌ها (${toFaDigits(customer.savedAddresses.length)})`, icon: MapPin },
                  { id: 'orders', label: 'سفارش‌ها', icon: Package },
                ].map((t) => {
                  const Icon = t.icon;
                  const active = accountTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setAccountTab(t.id as any);
                        setError(null);
                        setSuccessMsg(null);
                      }}
                      className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        active
                          ? 'bg-[#24160F] text-[#FAF5EE] shadow-xs'
                          : 'text-[#5A4333] hover:text-[#24160F]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {accountTab === 'wallet' && (
                <div className="space-y-4">
                  {loadingWallet ? (
                    <div className="py-10 flex justify-center">
                      <Loader2 className="w-5 h-5 animate-spin text-[#9E6434]" />
                    </div>
                  ) : walletError ? (
                    <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs text-rose-800">
                      {walletError}
                    </div>
                  ) : (
                    <>
                      <div className="rounded-2xl bg-gradient-to-br from-[#24160F] to-[#4A2E1E] text-[#FAF5EE] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] opacity-80 flex items-center gap-1.5">
                            <Wallet className="w-4 h-4 text-[#E6B88A]" />
                            اعتبار قابل استفاده کیف پول
                          </span>
                          <span className="text-[10px] rounded-full bg-white/15 px-2.5 py-0.5">
                            آنلاین و حضوری
                          </span>
                        </div>
                        <div className="text-2xl font-black tabular-nums">
                          {formatMoneyFa(walletSummary?.availableRial || 0, currencyMode)}
                        </div>
                        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/15 text-[11px]">
                          <div>
                            <div className="opacity-70">رزرو در پرداخت</div>
                            <div className="font-bold tabular-nums mt-0.5">
                              {formatMoneyFa(walletSummary?.reservedRial || 0, currencyMode)}
                            </div>
                          </div>
                          <div>
                            <div className="opacity-70">کل پاداش‌ها</div>
                            <div className="font-bold tabular-nums mt-0.5">
                              {formatMoneyFa(walletSummary?.totalEarnedRial || 0, currencyMode)}
                            </div>
                          </div>
                          <div>
                            <div className="opacity-70">کل مصرف‌شده</div>
                            <div className="font-bold tabular-nums mt-0.5">
                              {formatMoneyFa(walletSummary?.totalSpentRial || 0, currencyMode)}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs font-bold text-[#3D2518]">
                          <span className="flex items-center gap-1.5">
                            <Gift className="w-3.5 h-3.5 text-[#9E6434]" />
                            اعتبارهای فعال (به ترتیب نزدیک‌ترین انقضا)
                          </span>
                          <span className="text-[11px] font-normal text-[#7D6553]">
                            {toFaDigits((walletSummary?.activeGrants || []).length)} مورد
                          </span>
                        </div>
                        {!walletSummary?.activeGrants?.length ? (
                          <div className="rounded-2xl border border-dashed border-[#DFCBB3] bg-white/60 p-4 text-center text-xs text-[#7D6553]">
                            در حال حاضر اعتبار فعال بدون انقضا در کیف پول شما ثبت نشده است. با خرید محصولات مشمول کمپین کش‌بک، پاداش به کیف پول شما افزوده می‌شود.
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {walletSummary.activeGrants.map((grant) => (
                              <div
                                key={grant.id}
                                className="rounded-2xl border border-[#E6D7C4] bg-white p-3 text-xs space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-bold text-[#24160F] truncate">
                                    {grant.campaignName}
                                  </span>
                                  <span className="font-black text-emerald-700 tabular-nums shrink-0">
                                    {formatMoneyFa(grant.remainingRial, currencyMode)}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#7D6553]">
                                  <span className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-[#9E6434]" />
                                    انقضا: {formatIranJalaliDateTime(grant.expiresAt)}
                                  </span>
                                  <span>
                                    {WALLET_SOURCE_CHANNEL_LABELS_FA[grant.sourceChannel] || grant.sourceChannel}
                                    {grant.sourceOrderCode ? ` · ${grant.sourceOrderCode}` : ''}
                                  </span>
                                </div>
                                {grant.reservedRial > 0 && (
                                  <div className="text-[10.5px] text-amber-700">
                                    مبلغ رزروشده در پرداخت باز: {formatMoneyFa(grant.reservedRial, currencyMode)}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {(walletSummary?.recentLedger?.length || 0) > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-bold text-[#3D2518]">گردش حساب اخیر کیف پول</div>
                          <div className="space-y-1.5 max-h-52 overflow-y-auto pl-1">
                            {walletSummary!.recentLedger.slice(0, 12).map((entry) => {
                              const isPositive = entry.signedDeltaRial > 0;
                              return (
                                <div
                                  key={entry.id}
                                  className="rounded-xl border border-[#EDE2D4] bg-white/80 px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                                >
                                  <div className="min-w-0">
                                    <div className="font-bold text-[#24160F] truncate">
                                      {WALLET_LEDGER_TYPE_LABELS_FA[entry.entryType] || entry.entryType}
                                      {entry.orderCode ? ` · ${entry.orderCode}` : ''}
                                    </div>
                                    <div className="text-[10px] text-[#7D6553] truncate">
                                      {formatIranJalaliDateTime(entry.createdAt)}
                                      {entry.note ? ` — ${entry.note}` : ''}
                                    </div>
                                  </div>
                                  <div
                                    className={`font-bold tabular-nums shrink-0 ${
                                      isPositive
                                        ? 'text-emerald-700'
                                        : entry.entryType === 'expire'
                                        ? 'text-slate-500'
                                        : 'text-rose-700'
                                    }`}
                                    dir="ltr"
                                  >
                                    {isPositive ? '+' : entry.signedDeltaRial < 0 ? '−' : ''}
                                    {formatMoneyFa(Math.abs(entry.amountRial), currencyMode)}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {accountTab === 'profile' && (
                <form onSubmit={(e) => void handleSaveProfile(e, false)} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-bold mb-1">نام و نام خانوادگی</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full rounded-xl border border-[#DFCBB3] bg-white px-3.5 py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold mb-1">جنسیت</label>
                    <div className="grid grid-cols-2 gap-2">
                      {([
                        { value: 'زن', label: 'خانم' },
                        { value: 'مرد', label: 'آقا' },
                      ] as const).map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setGender(opt.value)}
                          className={`rounded-xl border py-2 text-xs font-bold transition-all cursor-pointer ${
                            gender === opt.value
                              ? 'bg-[#24160F] text-[#FAF5EE] border-[#24160F]'
                              : 'bg-white text-[#4C311E] border-[#DFCBB3] hover:border-[#9E6434]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold mb-1">شماره موبایل (تأییدشده)</label>
                    <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs">
                      <span className="font-mono font-bold text-emerald-900" dir="ltr">
                        {customer.mobile}
                      </span>
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        تأیید پیامکی
                      </span>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold mb-1">تاریخ تولد (شمسی)</label>
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={bDay}
                        onChange={(e) => setBDay(e.target.value)}
                        className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2 text-xs"
                      >
                        <option value="">روز</option>
                        {jalaliDays.map((d) => (
                          <option key={d} value={d}>
                            {toFaDigits(d)}
                          </option>
                        ))}
                      </select>
                      <select
                        value={bMonth}
                        onChange={(e) => setBMonth(e.target.value)}
                        className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2 text-xs"
                      >
                        <option value="">ماه</option>
                        {JALALI_MONTHS.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={bYear}
                        onChange={(e) => setBYear(e.target.value)}
                        className="rounded-xl border border-[#DFCBB3] bg-white px-2.5 py-2 text-xs"
                      >
                        <option value="">سال</option>
                        {jalaliYears.map((y) => (
                          <option key={y} value={y}>
                            {toFaDigits(y)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#5A4435] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={marketingOptIn}
                      onChange={(e) => setMarketingOptIn(e.target.checked)}
                    />
                    <span>دریافت پیامک تخفیف‌ها و هدیه تولد</span>
                  </label>

                  <div className="flex items-center justify-between gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      خروج از حساب
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-xl bg-[#24160F] hover:bg-[#3A2418] text-[#FAF5EE] px-5 py-2.5 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      ذخیره تغییرات
                    </button>
                  </div>
                </form>
              )}

              {accountTab === 'addresses' && (
                <div className="space-y-3">
                  {!addingAddr ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setAddingAddr(true)}
                        className="w-full rounded-2xl border border-dashed border-[#C7AC8C] bg-[#F8F0E5] hover:bg-[#F2E5D3] py-3 text-xs font-bold text-[#4C2E1B] flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        افزودن آدرس جدید روی نقشه
                      </button>

                      {customer.savedAddresses.length === 0 ? (
                        <p className="text-center text-xs text-[#7D6553] py-6">
                          هنوز آدرسی ذخیره نکرده‌اید.
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {customer.savedAddresses.map((addr) => (
                            <div
                              key={addr.id}
                              className="rounded-2xl border border-[#E6D7C4] bg-white p-3.5 flex items-start justify-between gap-3"
                            >
                              <div className="space-y-1 text-xs">
                                <div className="font-bold flex items-center gap-1.5">
                                  <MapPin className="w-3.5 h-3.5 text-[#9E6434]" />
                                  <span>{addr.label}</span>
                                </div>
                                <p className="text-[#5A4435] leading-relaxed">{addr.address}</p>
                                {(addr.plaque || addr.unit) && (
                                  <p className="text-[11px] text-[#8B725E]">
                                    {addr.plaque ? `پلاک ${addr.plaque}` : ''}{' '}
                                    {addr.unit ? `واحد ${addr.unit}` : ''}
                                  </p>
                                )}
                              </div>
                              <div className="flex flex-col gap-1.5 shrink-0">
                                {onSelectAddressForCheckout && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onSelectAddressForCheckout(addr);
                                      onClose();
                                    }}
                                    className="rounded-lg bg-[#24160F] text-[#FAF5EE] px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                                  >
                                    انتخاب
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAddress(addr.id)}
                                  className="rounded-lg text-rose-600 hover:bg-rose-50 p-1.5 self-end cursor-pointer"
                                  title="حذف آدرس"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <form onSubmit={handleSaveNewAddress} className="space-y-3 text-xs">
                      <LocationMapPicker
                        theme="editorial"
                        lat={newAddrLat}
                        lng={newAddrLng}
                        activeBranchCoords={activeBranchCoords}
                        heightClass="h-48"
                        onSelect={({ lat, lng, address }) => {
                          setNewAddrLat(lat);
                          setNewAddrLng(lng);
                          if (address) setNewAddrText(address);
                        }}
                      />
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={newAddrLabel}
                          onChange={(e) => setNewAddrLabel(e.target.value)}
                          placeholder="عنوان (منزل/محل کار)"
                          className="rounded-xl border border-[#DFCBB3] bg-white px-3 py-2"
                        />
                        <input
                          type="text"
                          value={newAddrPlaque}
                          onChange={(e) => setNewAddrPlaque(e.target.value)}
                          placeholder="پلاک"
                          className="rounded-xl border border-[#DFCBB3] bg-white px-3 py-2"
                        />
                        <input
                          type="text"
                          value={newAddrUnit}
                          onChange={(e) => setNewAddrUnit(e.target.value)}
                          placeholder="واحد"
                          className="rounded-xl border border-[#DFCBB3] bg-white px-3 py-2"
                        />
                      </div>
                      <textarea
                        rows={2}
                        required
                        value={newAddrText}
                        onChange={(e) => setNewAddrText(e.target.value)}
                        placeholder="نشانی دقیق تحویل..."
                        className="w-full rounded-xl border border-[#DFCBB3] bg-white px-3 py-2"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setAddingAddr(false)}
                          className="rounded-xl border border-[#DFCBB3] px-3.5 py-2 font-bold text-[#5A4435] cursor-pointer"
                        >
                          انصراف
                        </button>
                        <button
                          type="submit"
                          disabled={busy}
                          className="rounded-xl bg-[#24160F] text-[#FAF5EE] px-4 py-2 font-bold cursor-pointer"
                        >
                          ذخیره آدرس
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {accountTab === 'orders' && (
                <div className="space-y-2.5">
                  {loadingOrders ? (
                    <div className="py-10 flex justify-center">
                      <Loader2 className="w-5 h-5 animate-spin text-[#9E6434]" />
                    </div>
                  ) : myOrders.length === 0 ? (
                    <p className="text-center text-xs text-[#7D6553] py-8">
                      هنوز سفارشی با این شماره ثبت نشده است.
                    </p>
                  ) : (
                    myOrders.map((ord) => (
                      <div
                        key={ord.id}
                        className="rounded-2xl border border-[#E6D7C4] bg-white p-3.5 flex items-start justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold" dir="ltr">
                              {ord.publicOrderCode}
                            </span>
                            <span className="rounded-full bg-[#F5E9D7] text-[#6B3E1E] px-2 py-0.5 text-[10px] font-bold">
                              {ORDER_STATUS_LABELS[ord.orderStatus]}
                            </span>
                          </div>
                          {ord.items && ord.items.length > 0 && (
                            <div className="text-[11px] text-[#5A4435] leading-relaxed">
                              {ord.items
                                .slice(0, 3)
                                .map((it) => {
                                  const meta = [it.saleTypeTitle, it.packagingTitle]
                                    .filter(Boolean)
                                    .join(' · ');
                                  return `${toFaDigits(it.quantity)}× ${it.productName}${meta ? ` (${meta})` : ''}`;
                                })
                                .join('، ')}
                              {ord.items.length > 3 && ` و ${toFaDigits(ord.items.length - 3)} قلم دیگر`}
                            </div>
                          )}
                          <div className="text-[11px] text-[#7D6553]">
                            {new Date(ord.createdAt).toLocaleString('fa-IR')} •{' '}
                            <strong className="text-[#24160F]">
                              {formatMoneyFa(ord.totalRial, currencyMode)}
                            </strong>
                          </div>
                        </div>
                        {onTrackOrder && (
                          <button
                            type="button"
                            onClick={() => {
                              onTrackOrder(ord);
                              onClose();
                            }}
                            className="rounded-xl bg-[#24160F] text-[#FAF5EE] px-3 py-1.5 text-[11px] font-bold cursor-pointer shrink-0"
                          >
                            مشاهده
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
