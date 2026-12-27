/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Lifecycle Action Modals for Fixed Assets:
 * - Improvement (اضافات و بهسازی) with live balanced GL preview
 * - Transfer Cost Center / Location (انتقال بخش / محل)
 * - Pause / Resume Depreciation (توقف / ازسرگیری استهلاک)
 * - Disposal / Scrap / Loss (واگذاری / اسقاط / مفقودی) with live balanced GL preview
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  PauseCircle,
  PlayCircle,
  PlusCircle,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  AccAccount,
  AccAssetCostAllocation,
  AccAssetCostScope,
  AccAssetDisposalType,
  AccFixedAsset,
} from '../../../shared/accounting';
import type { Department } from '../../../types';
import {
  disposeFixedAssetApi,
  recordAssetImprovementApi,
  toggleFixedAssetPauseApi,
  transferFixedAssetApi,
} from '../../../services/accountingService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../../utils/persianUtils';
import ShamsiDatePicker from '../../ShamsiDatePicker';
import SearchableSelect from '../../SearchableSelect';
import { RialInput } from '../../ui/RialInput';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';

export type AssetLifecycleActionType = 'improvement' | 'transfer' | 'pause' | 'dispose';

interface Props {
  action: AssetLifecycleActionType | null;
  asset: AccFixedAsset | null;
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  departments: Department[];
  onClose: () => void;
  onDone: () => Promise<void>;
}

export const FixedAssetLifecycleModals: React.FC<Props> = ({
  action,
  asset,
  activeBranchId,
  activePeriodId,
  accounts,
  departments,
  onClose,
  onDone,
}) => {
  const feedback = useErpFeedback();
  const [submitting, setSubmitting] = useState(false);

  // Common date
  const [eventDate, setEventDate] = useState(getTodayJalali());
  const [description, setDescription] = useState('');

  // Improvement
  const [impAmount, setImpAmount] = useState(0);
  const [impCounterpartyAccountId, setImpCounterpartyAccountId] = useState('');
  const [impNewLife, setImpNewLife] = useState('');

  // Transfer
  const [transferScope, setTransferScope] = useState<AccAssetCostScope>('department');
  const [transferDeptId, setTransferDeptId] = useState('');
  const [transferLocation, setTransferLocation] = useState('');
  const [useTransferSplit, setUseTransferSplit] = useState(false);
  const [transferSplitRows, setTransferSplitRows] = useState<
    Array<{ id: string; scope: AccAssetCostScope; departmentId: string; percent: string }>
  >([]);

  // Pause
  const [pauseReason, setPauseReason] = useState('');

  // Disposal
  const [disposalType, setDisposalType] = useState<AccAssetDisposalType>('sale');
  const [proceedsRial, setProceedsRial] = useState(0);
  const [proceedsAccountId, setProceedsAccountId] = useState('');
  const [gainAccountId, setGainAccountId] = useState('');
  const [lossAccountId, setLossAccountId] = useState('');

  const postableOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    [accounts]
  );

  const accountLabel = (id?: string | null) => {
    if (!id) return 'تعیین‌نشده';
    const found = accounts.find((a) => a.id === id);
    return found ? `${found.code} — ${found.title}` : id;
  };

  const departmentOptions = useMemo(
    () => departments.map((d) => ({ value: d.id, label: d.name })),
    [departments]
  );

  useEffect(() => {
    if (!action || !asset) return;
    setEventDate(getTodayJalali());
    setDescription('');
    const defCash =
      accounts.find((a) => a.isPostable && a.code.startsWith('1102'))?.id ||
      accounts.find((a) => a.isPostable && a.code.startsWith('1101'))?.id ||
      '';
    const defGain =
      accounts.find((a) => a.isPostable && a.category === 'revenue' && a.code.startsWith('69'))?.id ||
      accounts.find((a) => a.isPostable && a.category === 'revenue')?.id ||
      '';
    const defLoss =
      accounts.find((a) => a.isPostable && a.category === 'expense' && a.code.startsWith('79'))?.id ||
      accounts.find((a) => a.isPostable && a.category === 'expense')?.id ||
      '';

    setImpAmount(0);
    setImpCounterpartyAccountId(defCash);
    setImpNewLife(asset.usefulLifeMonths ? String(asset.usefulLifeMonths) : '');

    setTransferScope(asset.costScope || 'department');
    setTransferDeptId(asset.departmentId || departments[0]?.id || '');
    setTransferLocation(asset.locationText || asset.location || '');
    if (asset.costAllocations && asset.costAllocations.length > 0) {
      setUseTransferSplit(true);
      setTransferSplitRows(
        asset.costAllocations.map((a, idx) => ({
          id: `t_${idx}_${Date.now()}`,
          scope: a.scope,
          departmentId: a.departmentId || departments[0]?.id || '',
          percent: String(a.percent),
        }))
      );
    } else {
      setUseTransferSplit(false);
      setTransferSplitRows([
        { id: 'tr1', scope: asset.costScope || 'department', departmentId: asset.departmentId || departments[0]?.id || '', percent: '50' },
        { id: 'tr2', scope: 'administrative', departmentId: '', percent: '50' },
      ]);
    }

    setPauseReason('');
    setDisposalType('sale');
    setProceedsRial(0);
    setProceedsAccountId(defCash);
    setGainAccountId(defGain);
    setLossAccountId(defLoss);
  }, [action, asset, accounts, departments]);

  if (!action || !asset) return null;

  const tag = asset.assetTag || asset.assetCode;
  const cost = asset.acquisitionCost;
  const accum = Math.min(cost, asset.accumulatedDepreciation);
  const nbv = Math.max(0, cost - accum);
  const effectiveProceeds = disposalType === 'sale' ? Math.max(0, proceedsRial) : 0;
  const gainLoss = effectiveProceeds - nbv; // >0 gain, <0 loss

  const transferSplitSum = transferSplitRows.reduce((s, r) => s + (Number(r.percent) || 0), 0);

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      if (action === 'improvement') {
        if (impAmount <= 0) {
          feedback.warning('مبلغ اضافات و بهسازی باید بزرگ‌تر از صفر باشد.');
          return;
        }
        if (!impCounterpartyAccountId) {
          feedback.warning('انتخاب حساب طرف مقابل الزامی است.');
          return;
        }
        const res = await recordAssetImprovementApi(
          asset.id,
          {
            periodId: activePeriodId,
            eventDate,
            amountRial: impAmount,
            counterpartyAccountId: impCounterpartyAccountId,
            newUsefulLifeMonths: impNewLife.trim() ? Number(impNewLife) : null,
            description: description.trim() || undefined,
          },
          activeBranchId
        );
        feedback.success(
          `اضافات ثبت شد و سند شماره ${toPersianDigits(res.journalVoucherNo)} صادر گردید.`
        );
      } else if (action === 'transfer') {
        let costAllocations: AccAssetCostAllocation[] = [];
        if (useTransferSplit) {
          if (Math.abs(transferSplitSum - 100) > 0.01) {
            feedback.warning('مجموع درصد تسهیم باید دقیقاً ۱۰۰٪ باشد.');
            return;
          }
          costAllocations = transferSplitRows.map((r) => ({
            scope: r.scope,
            departmentId: r.scope === 'department' ? r.departmentId || null : null,
            departmentName:
              r.scope === 'department'
                ? departments.find((d) => d.id === r.departmentId)?.name || null
                : null,
            percent: Number(r.percent) || 0,
          }));
        }
        await transferFixedAssetApi(
          asset.id,
          {
            eventDate,
            costScope: useTransferSplit ? costAllocations[0].scope : transferScope,
            departmentId: useTransferSplit
              ? costAllocations[0].departmentId
              : transferScope === 'department'
                ? transferDeptId
                : null,
            costAllocations,
            locationText: transferLocation.trim() || null,
            description: description.trim() || undefined,
          },
          activeBranchId
        );
        feedback.success('انتقال مرکز هزینه / محل استقرار با موفقیت ثبت شد.');
      } else if (action === 'pause') {
        const willPause = !asset.isDepreciationPaused && asset.status !== 'paused';
        await toggleFixedAssetPauseApi(
          asset.id,
          {
            paused: willPause,
            reason: pauseReason.trim() || undefined,
            eventDate,
          },
          activeBranchId
        );
        feedback.success(willPause ? 'استهلاک این دارایی متوقف شد.' : 'استهلاک این دارایی ازسرگیری شد.');
      } else if (action === 'dispose') {
        if (effectiveProceeds > 0 && !proceedsAccountId) {
          feedback.warning('برای مبلغ حاصل از فروش، انتخاب حساب دریافتنی/بانک/صندوق الزامی است.');
          return;
        }
        if (gainLoss > 0 && !gainAccountId) {
          feedback.warning('برای سود فروش دارایی، انتخاب حساب سود واگذاری الزامی است.');
          return;
        }
        if (gainLoss < 0 && !lossAccountId) {
          feedback.warning('برای زیان واگذاری/اسقاط، انتخاب حساب زیان واگذاری الزامی است.');
          return;
        }
        const res = await disposeFixedAssetApi(
          asset.id,
          {
            periodId: activePeriodId,
            disposalDate: eventDate,
            disposalType,
            proceedsRial: effectiveProceeds,
            proceedsAccountId: effectiveProceeds > 0 ? proceedsAccountId : null,
            gainAccountId: gainLoss > 0 ? gainAccountId : null,
            lossAccountId: gainLoss < 0 ? lossAccountId : null,
            disposalNotes: description.trim() || null,
          },
          activeBranchId
        );
        feedback.success(
          `واگذاری / اسقاط ثبت شد و سند شماره ${toPersianDigits(res.journalVoucherNo)} صادر گردید.`
        );
      }
      await onDone();
      onClose();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای عملیات');
    } finally {
      setSubmitting(false);
    }
  };

  const willPause = !asset.isDepreciationPaused && asset.status !== 'paused';

  return (
    <UnifiedModal
      open={Boolean(action)}
      onClose={onClose}
      title={
        action === 'improvement'
          ? 'ثبت اضافات و بهسازی دارایی ثابت'
          : action === 'transfer'
            ? 'انتقال مرکز هزینه و محل استقرار'
            : action === 'pause'
              ? willPause
                ? 'توقف موقت استهلاک دارایی'
                : 'ازسرگیری استهلاک دارایی'
              : 'واگذاری، فروش یا اسقاط دارایی ثابت'
      }
      subtitle={`${tag} — ${asset.title}`}
      icon={
        action === 'improvement' ? (
          <Wrench className="w-5 h-5" />
        ) : action === 'transfer' ? (
          <ArrowRightLeft className="w-5 h-5" />
        ) : action === 'pause' ? (
          willPause ? (
            <PauseCircle className="w-5 h-5" />
          ) : (
            <PlayCircle className="w-5 h-5" />
          )
        ) : (
          <Trash2 className="w-5 h-5" />
        )
      }
      maxWidth="lg"
      footer={
        <div className="flex items-center justify-end gap-2">
          <ErpButton variant="secondary" size="sm" onClick={onClose}>
            انصراف
          </ErpButton>
          <ErpButton
            variant={action === 'dispose' ? 'danger' : 'primary'}
            size="sm"
            onClick={handleSubmit}
            disabled={submitting}
          >
            {submitting
              ? 'در حال ثبت...'
              : action === 'dispose'
                ? 'ثبت قطعی واگذاری و صدور سند'
                : action === 'improvement'
                  ? 'ثبت بهسازی و صدور سند'
                  : action === 'pause'
                    ? willPause
                      ? 'توقف استهلاک'
                      : 'ازسرگیری استهلاک'
                    : 'ثبت انتقال'}
          </ErpButton>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <div>
          <label className="block font-bold text-slate-300 mb-1">تاریخ عملیات (شمسی)</label>
          <ShamsiDatePicker value={eventDate} onChange={setEventDate} />
        </div>

        {action === 'improvement' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-300 mb-1">مبلغ اضافات / بهسازی (ریال) *</label>
                <RialInput
                  value={impAmount}
                  onValueChange={setImpAmount}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-300 mb-1">عمر مفید جدید (ماه، اختیاری)</label>
                <input
                  type="number"
                  dir="ltr"
                  min={1}
                  value={impNewLife}
                  onChange={(e) => setImpNewLife(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold text-slate-300 mb-1">
                حساب طرف مقابل (بانک / صندوق / حساب پرداختنی) *
              </label>
              <SearchableSelect
                options={postableOptions}
                value={impCounterpartyAccountId}
                onChange={(v) => setImpCounterpartyAccountId(v)}
                placeholder="انتخاب حساب..."
              />
            </div>

            {/* Live Balanced GL Preview */}
            {impAmount > 0 && (
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-2">
                <div className="font-black text-emerald-300">پیش‌نمایش سند حسابداری متوازن</div>
                <table className="w-full text-[11px] text-right">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1">حساب</th>
                      <th className="py-1">بدهکار</th>
                      <th className="py-1">بستانکار</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    <tr>
                      <td className="py-1.5 text-slate-200">{accountLabel(asset.assetAccountId)}</td>
                      <td className="py-1.5 font-mono text-emerald-300" dir="ltr">
                        {formatWithCommas(impAmount)}
                      </td>
                      <td className="py-1.5 text-slate-500">0</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-200">{accountLabel(impCounterpartyAccountId)}</td>
                      <td className="py-1.5 text-slate-500">0</td>
                      <td className="py-1.5 font-mono text-amber-300" dir="ltr">
                        {formatWithCommas(impAmount)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {action === 'transfer' && (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useTransferSplit}
                onChange={(e) => setUseTransferSplit(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950 text-emerald-500"
              />
              <span>تسهیم درصدی بین چند بخش (جمع ۱۰۰٪)</span>
            </label>

            {!useTransferSplit ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">مرکز هزینه مقصد</label>
                  <select
                    value={transferScope}
                    onChange={(e) => setTransferScope(e.target.value as AccAssetCostScope)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                  >
                    <option value="department">دپارتمان مشخص</option>
                    <option value="shared_production">تولیدی مشترک</option>
                    <option value="administrative">بخش اداری</option>
                  </select>
                </div>
                {transferScope === 'department' && (
                  <div>
                    <label className="block font-bold text-slate-300 mb-1">دپارتمان مقصد</label>
                    <SearchableSelect
                      options={departmentOptions}
                      value={transferDeptId}
                      onChange={(v) => setTransferDeptId(v)}
                      placeholder="انتخاب دپارتمان..."
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {transferSplitRows.map((row) => (
                  <div key={row.id} className="grid grid-cols-12 gap-2 items-center">
                    <select
                      value={row.scope}
                      onChange={(e) =>
                        setTransferSplitRows((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, scope: e.target.value as AccAssetCostScope } : r
                          )
                        )
                      }
                      className="col-span-4 px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                    >
                      <option value="department">دپارتمان</option>
                      <option value="shared_production">تولیدی مشترک</option>
                      <option value="administrative">اداری</option>
                    </select>
                    <div className="col-span-5">
                      {row.scope === 'department' ? (
                        <SearchableSelect
                          options={departmentOptions}
                          value={row.departmentId}
                          onChange={(v) =>
                            setTransferSplitRows((prev) =>
                              prev.map((r) => (r.id === row.id ? { ...r, departmentId: v } : r))
                            )
                          }
                          placeholder="دپارتمان..."
                        />
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {row.scope === 'shared_production' ? 'تولیدی مشترک' : 'اداری'}
                        </span>
                      )}
                    </div>
                    <input
                      type="number"
                      dir="ltr"
                      value={row.percent}
                      onChange={(e) =>
                        setTransferSplitRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, percent: e.target.value } : r))
                        )
                      }
                      className="col-span-2 px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setTransferSplitRows((prev) =>
                          prev.length > 1 ? prev.filter((r) => r.id !== row.id) : prev
                        )
                      }
                      className="col-span-1 text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                <div className="flex items-center justify-between">
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    icon={<PlusCircle className="w-3.5 h-3.5" />}
                    onClick={() =>
                      setTransferSplitRows((prev) => [
                        ...prev,
                        { id: `t_${Date.now()}`, scope: 'department', departmentId: departments[0]?.id || '', percent: '0' },
                      ])
                    }
                  >
                    افزودن ردیف
                  </ErpButton>
                  <span className={Math.abs(transferSplitSum - 100) <= 0.01 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                    جمع: {toPersianDigits(transferSplitSum)}٪
                  </span>
                </div>
              </div>
            )}

            <div>
              <label className="block font-bold text-slate-300 mb-1">محل استقرار جدید</label>
              <input
                type="text"
                value={transferLocation}
                onChange={(e) => setTransferLocation(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
              />
            </div>
          </div>
        )}

        {action === 'pause' && (
          <div>
            <label className="block font-bold text-slate-300 mb-1">
              {willPause ? 'علت توقف موقت استهلاک' : 'توضیحات ازسرگیری استهلاک'}
            </label>
            <input
              type="text"
              value={pauseReason}
              onChange={(e) => setPauseReason(e.target.value)}
              placeholder={willPause ? 'مثال: تعمیرات اساسی یا خروج موقت از خط تولید' : 'اختیاری'}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
          </div>
        )}

        {action === 'dispose' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-300 mb-1">نوع خروج دارایی</label>
                <select
                  value={disposalType}
                  onChange={(e) => setDisposalType(e.target.value as AccAssetDisposalType)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
                >
                  <option value="sale">فروش دارایی</option>
                  <option value="scrap">اسقاط / اوراق</option>
                  <option value="loss">مفقودی / از بین رفتن</option>
                </select>
              </div>
              {disposalType === 'sale' && (
                <div>
                  <label className="block font-bold text-slate-300 mb-1">مبلغ فروش (ریال)</label>
                  <RialInput
                    value={proceedsRial}
                    onValueChange={setProceedsRial}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white font-mono"
                  />
                </div>
              )}
            </div>

            {effectiveProceeds > 0 && (
              <div>
                <label className="block font-bold text-slate-300 mb-1">حساب دریافت وجه فروش *</label>
                <SearchableSelect
                  options={postableOptions}
                  value={proceedsAccountId}
                  onChange={(v) => setProceedsAccountId(v)}
                  placeholder="بانک / صندوق / حساب دریافتنی..."
                />
              </div>
            )}

            {gainLoss > 0 && (
              <div>
                <label className="block font-bold text-emerald-300 mb-1">حساب سود حاصل از واگذاری *</label>
                <SearchableSelect
                  options={postableOptions}
                  value={gainAccountId}
                  onChange={(v) => setGainAccountId(v)}
                  placeholder="انتخاب حساب سود..."
                />
              </div>
            )}

            {gainLoss < 0 && (
              <div>
                <label className="block font-bold text-rose-300 mb-1">حساب زیان حاصل از واگذاری / اسقاط *</label>
                <SearchableSelect
                  options={postableOptions}
                  value={lossAccountId}
                  onChange={(v) => setLossAccountId(v)}
                  placeholder="انتخاب حساب زیان..."
                />
              </div>
            )}

            {/* Live Balanced Disposal GL Preview */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-black text-sky-300">پیش‌نمایش سند حسابداری واگذاری (تراز کامل)</span>
                <span
                  className={`font-bold ${
                    gainLoss > 0
                      ? 'text-emerald-300'
                      : gainLoss < 0
                        ? 'text-rose-300'
                        : 'text-slate-300'
                  }`}
                >
                  {gainLoss > 0
                    ? `سود: ${formatWithCommas(gainLoss)}`
                    : gainLoss < 0
                      ? `زیان: ${formatWithCommas(Math.abs(gainLoss))}`
                      : 'سر‌به‌سر (بدون سود/زیان)'}
                </span>
              </div>
              <table className="w-full text-[11px] text-right">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1">حساب</th>
                    <th className="py-1">بدهکار</th>
                    <th className="py-1">بستانکار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {effectiveProceeds > 0 && (
                    <tr>
                      <td className="py-1 text-slate-200">{accountLabel(proceedsAccountId)}</td>
                      <td className="py-1 font-mono text-emerald-300" dir="ltr">
                        {formatWithCommas(effectiveProceeds)}
                      </td>
                      <td className="py-1 text-slate-500">0</td>
                    </tr>
                  )}
                  {accum > 0 && (
                    <tr>
                      <td className="py-1 text-slate-200">{accountLabel(asset.accumulatedDepAccountId)}</td>
                      <td className="py-1 font-mono text-emerald-300" dir="ltr">
                        {formatWithCommas(accum)}
                      </td>
                      <td className="py-1 text-slate-500">0</td>
                    </tr>
                  )}
                  {gainLoss < 0 && (
                    <tr>
                      <td className="py-1 text-rose-300">{accountLabel(lossAccountId)}</td>
                      <td className="py-1 font-mono text-rose-300" dir="ltr">
                        {formatWithCommas(Math.abs(gainLoss))}
                      </td>
                      <td className="py-1 text-slate-500">0</td>
                    </tr>
                  )}
                  <tr>
                    <td className="py-1 text-slate-200">{accountLabel(asset.assetAccountId)}</td>
                    <td className="py-1 text-slate-500">0</td>
                    <td className="py-1 font-mono text-amber-300" dir="ltr">
                      {formatWithCommas(cost)}
                    </td>
                  </tr>
                  {gainLoss > 0 && (
                    <tr>
                      <td className="py-1 text-emerald-300">{accountLabel(gainAccountId)}</td>
                      <td className="py-1 text-slate-500">0</td>
                      <td className="py-1 font-mono text-emerald-300" dir="ltr">
                        {formatWithCommas(gainLoss)}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              <div className="flex items-center justify-between pt-1 border-t border-slate-800 text-[11px] font-bold">
                <span className="text-slate-400">جمع ستون‌ها (کنترل تراز):</span>
                <span className="font-mono text-emerald-300" dir="ltr">
                  Dr {formatWithCommas(effectiveProceeds + accum + Math.max(0, -gainLoss))} = Cr{' '}
                  {formatWithCommas(cost + Math.max(0, gainLoss))}
                </span>
              </div>
            </div>
          </>
        )}

        {action !== 'pause' && (
          <div>
            <label className="block font-bold text-slate-300 mb-1">شرح / یادداشت</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="اختیاری"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white"
            />
          </div>
        )}
      </div>
    </UnifiedModal>
  );
};
