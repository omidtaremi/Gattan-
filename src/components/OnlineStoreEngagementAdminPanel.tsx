/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Sub-Panels for Managing Online Storefront Promo Codes & Customer Reviews.
 * Uses native ERP styling so ERP look & feel stays completely consistent.
 */

import React, { useEffect, useState } from 'react';
import { RialInput } from './ui/RialInput';
import {
  CheckCircle2,
  MessageSquare,
  Plus,
  RefreshCw,
  Star,
  Tag,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  deletePromoCodeAdminApi,
  deleteReviewAdminApi,
  fetchPromoCodesAdmin,
  fetchReviewsAdminApi,
  moderateReviewAdminApi,
  savePromoCodeAdmin,
} from '../services/onlineStoreService';
import {
  formatMoneyFa,
  toFaDigits,
  type CurrencyDisplayMode,
} from '../shared/currency';
import type {
  OnlineProductReviewRecord,
  OnlinePromoCodeRecord,
  ProductReviewStatus,
  PromoDiscountType,
} from '../shared/onlineStore';
import { useErpFeedback } from './ui/ToastContext';

export const OnlinePromoCodesAdminPanel: React.FC<{
  currencyMode: CurrencyDisplayMode;
}> = ({ currencyMode }) => {
  const toast = useErpFeedback();
  const [promos, setPromos] = useState<OnlinePromoCodeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [code, setCode] = useState('');
  const [titleFa, setTitleFa] = useState('');
  const [discountType, setDiscountType] = useState<PromoDiscountType>('percent');
  const [discountValue, setDiscountValue] = useState('10');
  const [maxDiscountToman, setMaxDiscountToman] = useState('');
  const [minOrderToman, setMinOrderToman] = useState('');
  const [maxUsesTotal, setMaxUsesTotal] = useState('0');
  const [maxUsesPerCustomer, setMaxUsesPerCustomer] = useState('1');
  const [expiresAt, setExpiresAt] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetchPromoCodesAdmin();
      setPromos(res.promoCodes || []);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در دریافت کدهای تخفیف');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const rawVal = Number(discountValue || 0);
      await savePromoCodeAdmin({
        code: code.trim().toUpperCase(),
        titleFa: titleFa.trim(),
        discountType,
        discountValue: discountType === 'percent' ? rawVal : Math.round(rawVal * 10),
        maxDiscountRial: maxDiscountToman ? Math.round(Number(maxDiscountToman) * 10) : 0,
        minOrderRial: minOrderToman ? Math.round(Number(minOrderToman) * 10) : 0,
        maxUsesTotal: Number(maxUsesTotal || 0),
        maxUsesPerCustomer: Number(maxUsesPerCustomer || 0),
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        isActive: true,
      });
      setCode('');
      setTitleFa('');
      setDiscountValue('10');
      setMaxDiscountToman('');
      setMinOrderToman('');
      setExpiresAt('');
      toast.success('کد تخفیف با موفقیت ثبت شد.');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت کد تخفیف');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (promo: OnlinePromoCodeRecord) => {
    try {
      await savePromoCodeAdmin({
        id: promo.id,
        code: promo.code,
        titleFa: promo.titleFa,
        discountType: promo.discountType,
        discountValue: promo.discountValue,
        maxDiscountRial: promo.maxDiscountRial,
        minOrderRial: promo.minOrderRial,
        maxUsesTotal: promo.maxUsesTotal,
        maxUsesPerCustomer: promo.maxUsesPerCustomer,
        startsAt: promo.startsAt,
        expiresAt: promo.expiresAt,
        isActive: !promo.isActive,
      });
      toast.success(promo.isActive ? 'کد تخفیف غیرفعال شد.' : 'کد تخفیف فعال شد.');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تغییر وضعیت کد');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deletePromoCodeAdminApi(id);
      toast.success('کد تخفیف حذف شد.');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در حذف کد تخفیف');
    }
  };

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleCreate}
        className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <Tag className="w-4 h-4 text-amber-600" />
            <span>ایجاد کد تخفیف جدید فروشگاه آنلاین</span>
          </h3>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>بروزرسانی</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              کد انگلیسی *
            </label>
            <input
              type="text"
              required
              dir="ltr"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="GATTAN15"
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              عنوان نمایشی
            </label>
            <input
              type="text"
              value={titleFa}
              onChange={(e) => setTitleFa(e.target.value)}
              placeholder="تخفیف اولین سفارش"
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              نوع تخفیف
            </label>
            <select
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as PromoDiscountType)}
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm"
            >
              <option value="percent">درصدی (%)</option>
              <option value="fixed_rial">مبلغ ثابت (تومان)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              {discountType === 'percent' ? 'درصد تخفیف (۱ تا ۱۰۰) *' : 'مبلغ تخفیف (تومان) *'}
            </label>
            {discountType === 'percent' ? (
              <input
                type="number"
                min={1}
                max={100}
                required
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm tabular-nums"
              />
            ) : (
              <RialInput
                required
                value={discountValue}
                onRawChange={setDiscountValue}
                className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm font-mono"
              />
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              حداقل سبد خرید (تومان)
            </label>
            <RialInput
              value={minOrderToman}
              onRawChange={setMinOrderToman}
              placeholder="۰ = بدون محدودیت"
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              سقف تخفیف درصدی (تومان)
            </label>
            <RialInput
              value={maxDiscountToman}
              onRawChange={setMaxDiscountToman}
              placeholder="۰ = بدون سقف"
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              سقف کل / هر مشتری (۰=نامحدود)
            </label>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                min={0}
                value={maxUsesTotal}
                onChange={(e) => setMaxUsesTotal(e.target.value)}
                title="سقف کل استفاده"
                placeholder="کل"
                className="w-full px-2.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm tabular-nums"
              />
              <input
                type="number"
                min={0}
                value={maxUsesPerCustomer}
                onChange={(e) => setMaxUsesPerCustomer(e.target.value)}
                title="سقف هر مشتری"
                placeholder="هر نفر"
                className="w-full px-2.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm tabular-nums"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              تاریخ انقضا (اختیاری)
            </label>
            <input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{saving ? 'در حال ثبت...' : 'ثبت کد تخفیف'}</span>
          </button>
        </div>
      </form>

      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 text-center text-xs text-zinc-500">در حال بارگذاری...</div>
        ) : promos.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500">
            هنوز کد تخفیفی ثبت نشده است.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-zinc-50 dark:bg-zinc-800/60 text-zinc-600 dark:text-zinc-300">
                <tr>
                  <th className="p-3">کد</th>
                  <th className="p-3">عنوان</th>
                  <th className="p-3">مقدار</th>
                  <th className="p-3">حداقل سفارش</th>
                  <th className="p-3">استفاده</th>
                  <th className="p-3">وضعیت</th>
                  <th className="p-3">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {promos.map((p) => (
                  <tr key={p.id}>
                    <td className="p-3 font-mono font-bold text-zinc-900 dark:text-zinc-100" dir="ltr">
                      {p.code}
                    </td>
                    <td className="p-3 text-zinc-700 dark:text-zinc-300">{p.titleFa || '—'}</td>
                    <td className="p-3 font-bold tabular-nums">
                      {p.discountType === 'percent'
                        ? `${toFaDigits(p.discountValue)}٪`
                        : formatMoneyFa(p.discountValue, currencyMode)}
                    </td>
                    <td className="p-3 tabular-nums text-zinc-600 dark:text-zinc-400">
                      {p.minOrderRial > 0 ? formatMoneyFa(p.minOrderRial, currencyMode) : 'ندارد'}
                    </td>
                    <td className="p-3 tabular-nums">
                      {toFaDigits(p.usedCount)}
                      {p.maxUsesTotal > 0 ? ` / ${toFaDigits(p.maxUsesTotal)}` : ' / ∞'}
                    </td>
                    <td className="p-3">
                      <button
                        type="button"
                        onClick={() => handleToggleActive(p)}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer ${
                          p.isActive
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500'
                        }`}
                      >
                        {p.isActive ? 'فعال' : 'غیرفعال'}
                      </button>
                    </td>
                    <td className="p-3">
                      <button
                        type="button"
                        onClick={() => handleDelete(p.id)}
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export const OnlineReviewsAdminPanel: React.FC = () => {
  const toast = useErpFeedback();
  const [reviews, setReviews] = useState<OnlineProductReviewRecord[]>([]);
  const [filter, setFilter] = useState<ProductReviewStatus | 'all'>('pending');
  const [loading, setLoading] = useState(true);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  const load = async (statusFilter: ProductReviewStatus | 'all' = filter) => {
    setLoading(true);
    try {
      const res = await fetchReviewsAdminApi(statusFilter);
      setReviews(res.reviews || []);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در دریافت دیدگاه‌ها');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(filter);
  }, [filter]);

  const handleModerate = async (review: OnlineProductReviewRecord, status: ProductReviewStatus) => {
    try {
      const reply = replyDrafts[review.id] !== undefined ? replyDrafts[review.id] : review.adminReply;
      await moderateReviewAdminApi(review.id, { status, adminReply: reply });
      toast.success(status === 'approved' ? 'دیدگاه تایید و در سایت منتشر شد.' : 'دیدگاه رد شد.');
      await load(filter);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در بروزرسانی دیدگاه');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteReviewAdminApi(id);
      toast.success('دیدگاه حذف شد.');
      await load(filter);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در حذف دیدگاه');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-amber-600" />
          <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            مدیریت دیدگاه‌ها و امتیاز مشتریان
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                filter === st
                  ? 'bg-amber-600 text-white'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
              }`}
            >
              {st === 'pending'
                ? 'در انتظار تأیید'
                : st === 'approved'
                ? 'منتشرشده'
                : st === 'rejected'
                ? 'ردشده'
                : 'همه'}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="p-8 text-center text-xs text-zinc-500 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800">
          در حال بارگذاری دیدگاه‌ها...
        </div>
      ) : reviews.length === 0 ? (
        <div className="p-8 text-center text-xs text-zinc-500 bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800">
          دیدگاهی در این بخش وجود ندارد.
        </div>
      ) : (
        <div className="space-y-3">
          {reviews.map((r) => (
            <div
              key={r.id}
              className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                    {r.authorName}
                  </span>
                  {r.isVerifiedBuyer && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                      خریدار تاییدشده
                    </span>
                  )}
                  <span className="text-xs text-zinc-500">· {r.productName || r.productId}</span>
                </div>
                <div className="flex items-center gap-1 text-amber-500">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Star
                      key={i}
                      className={`w-3.5 h-3.5 ${i < r.rating ? 'fill-amber-500' : 'text-zinc-300 dark:text-zinc-700'}`}
                    />
                  ))}
                </div>
              </div>

              <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">{r.comment}</p>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                <input
                  type="text"
                  value={replyDrafts[r.id] !== undefined ? replyDrafts[r.id] : r.adminReply || ''}
                  onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                  placeholder="پاسخ اختیاری گاتان به این دیدگاه..."
                  className="flex-1 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs"
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleModerate(r, 'approved')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>تأیید و انتشار</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModerate(r, 'rejected')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 text-xs font-bold cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>رد</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(r.id)}
                    className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    title="حذف"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
