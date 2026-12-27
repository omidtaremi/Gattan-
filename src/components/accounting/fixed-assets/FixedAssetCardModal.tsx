/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Full Fixed Asset Card Modal with QR preview, cost allocation breakdown,
 * depreciation run history, immutable lifecycle events timeline, and safe print view.
 */

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { FileText, History, Printer } from 'lucide-react';
import {
  ACC_ASSET_EVENT_LABELS_FA,
  type AccDepreciationRun,
  type AccFixedAsset,
  type AccFixedAssetCategory,
  type AccFixedAssetEvent,
} from '../../../shared/accounting';
import type { Department } from '../../../types';
import { fetchFixedAssetCard } from '../../../services/accountingService';
import { formatWithCommas, toPersianDigits } from '../../../utils/persianUtils';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import {
  formatAllocationsSummary,
  getMethodLabel,
  getStatusBadgeClass,
  getStatusLabel,
} from './fixedAssetUiUtils';

interface Props {
  open: boolean;
  assetId: string | null;
  activeBranchId: string;
  departments: Department[];
  onClose: () => void;
}

export const FixedAssetCardModal: React.FC<Props> = ({
  open,
  assetId,
  activeBranchId,
  departments,
  onClose,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [qrUrl, setQrUrl] = useState('');
  const [card, setCard] = useState<{
    asset: AccFixedAsset;
    category: AccFixedAssetCategory | null;
    events: AccFixedAssetEvent[];
    depreciationRuns: AccDepreciationRun[];
    depreciableBase: number;
    netBookValue: number;
    remainingDepreciable: number;
  } | null>(null);

  useEffect(() => {
    let active = true;
    if (!open || !assetId) {
      setCard(null);
      setQrUrl('');
      return;
    }
    setLoading(true);
    fetchFixedAssetCard(assetId, activeBranchId)
      .then(async (res) => {
        if (!active) return;
        setCard(res);
        const tag = res.asset.assetTag || res.asset.assetCode;
        try {
          const url = await QRCode.toDataURL(
            JSON.stringify({
              type: 'GATTAN_FIXED_ASSET',
              tag,
              branch: res.asset.branchId,
              id: res.asset.id,
            }),
            { width: 160, margin: 1 }
          );
          if (active) setQrUrl(url);
        } catch {
          // ignore qr failure
        }
      })
      .catch((err: any) => {
        if (active) feedback.error(err?.message || 'خطا در دریافت کارت دارایی');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, assetId, activeBranchId, feedback]);

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="کارت جامع دارایی ثابت"
      subtitle={
        card
          ? `${card.asset.assetTag || card.asset.assetCode} — ${card.asset.title}`
          : 'در حال بارگذاری...'
      }
      icon={<FileText className="w-5 h-5" />}
      maxWidth="2xl"
      footer={
        <div className="flex items-center justify-end gap-2 print:hidden">
          <ErpButton variant="secondary" size="sm" onClick={onClose}>
            بستن
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<Printer className="w-4 h-4" />}
            onClick={() => window.print()}
            disabled={!card}
          >
            چاپ کارت دارایی
          </ErpButton>
        </div>
      }
    >
      {loading || !card ? (
        <div className="py-12 text-center text-xs text-slate-400">
          {loading ? 'در حال دریافت اطلاعات کارت دارایی...' : 'اطلاعاتی یافت نشد.'}
        </div>
      ) : (
        <div className="space-y-5 text-xs">
          {/* Top identity block */}
          <div className="flex flex-col sm:flex-row gap-4 bg-slate-950/70 border border-slate-800 rounded-2xl p-4">
            <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-3 min-w-0">
              <div>
                <div className="text-[11px] text-slate-500">کد پلاک یکتا</div>
                <div className="font-mono font-black text-sky-300 mt-0.5" dir="ltr">
                  {card.asset.assetTag || card.asset.assetCode}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">وضعیت</div>
                <div className="mt-0.5">
                  <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${getStatusBadgeClass(card.asset.status)}`}>
                    {getStatusLabel(card.asset.status)}
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">تاریخ خرید (شروع استهلاک)</div>
                <div className="font-mono font-bold text-slate-200 mt-0.5" dir="ltr">
                  {toPersianDigits(card.asset.acquisitionDate)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">طبقه</div>
                <div className="font-bold text-slate-200 mt-0.5 truncate">
                  {card.category ? `${card.category.code} — ${card.category.title}` : card.asset.category}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">روش / عمر مفید</div>
                <div className="font-bold text-slate-200 mt-0.5">
                  {getMethodLabel(card.asset.depreciationMethod)} ({toPersianDigits(card.asset.usefulLifeMonths || 0)} ماه)
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">محل استقرار</div>
                <div className="font-bold text-slate-200 mt-0.5 truncate">
                  {card.asset.locationText || card.asset.location || '—'}
                </div>
              </div>
              <div className="col-span-2 sm:col-span-3">
                <div className="text-[11px] text-slate-500">تخصیص هزینه استهلاک</div>
                <div className="font-bold text-emerald-300 mt-0.5">
                  {formatAllocationsSummary(card.asset, departments)}
                </div>
              </div>
            </div>

            {qrUrl && (
              <div className="w-24 h-24 shrink-0 rounded-xl bg-white p-1.5 border border-slate-700 self-center sm:self-start">
                <img src={qrUrl} alt="QR" className="w-full h-full object-contain" />
              </div>
            )}
          </div>

          {/* Financial summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 min-w-0">
              <div className="text-[11px] text-slate-400 truncate">بهای تمام‌شده</div>
              <div className="font-mono text-sm font-black text-white mt-1 tabular-nums break-words" dir="ltr">
                {formatWithCommas(card.asset.acquisitionCost)}
              </div>
            </div>
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 min-w-0">
              <div className="text-[11px] text-slate-400 truncate">استهلاک انباشته</div>
              <div className="font-mono text-sm font-black text-amber-300 mt-1 tabular-nums break-words" dir="ltr">
                {formatWithCommas(card.asset.accumulatedDepreciation)}
              </div>
            </div>
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 min-w-0">
              <div className="text-[11px] text-slate-400 truncate">ارزش دفتری (NBV)</div>
              <div className="font-mono text-sm font-black text-emerald-300 mt-1 tabular-nums break-words" dir="ltr">
                {formatWithCommas(card.netBookValue)}
              </div>
            </div>
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 min-w-0">
              <div className="text-[11px] text-slate-400 truncate">مانده استهلاک‌پذیر</div>
              <div className="font-mono text-sm font-black text-sky-300 mt-1 tabular-nums break-words" dir="ltr">
                {formatWithCommas(card.remainingDepreciable)}
              </div>
            </div>
          </div>

          {/* Lifecycle events timeline */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h4 className="font-black text-white flex items-center gap-2">
              <History className="w-4 h-4 text-sky-400" />
              تاریخچه رویدادهای دارایی ({toPersianDigits(card.events.length)})
            </h4>
            <div className="overflow-x-auto max-h-[220px] overflow-y-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2">تاریخ</th>
                    <th className="p-2">رویداد</th>
                    <th className="p-2">مبلغ (ریال)</th>
                    <th className="p-2">شماره سند</th>
                    <th className="p-2">شرح</th>
                    <th className="p-2">ثبت‌کننده</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {card.events.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-4 text-center text-slate-500">
                        رویدادی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    card.events.map((evt) => (
                      <tr key={evt.id}>
                        <td className="p-2 font-mono text-slate-300 whitespace-nowrap" dir="ltr">
                          {toPersianDigits(evt.eventDate)}
                        </td>
                        <td className="p-2 font-bold text-slate-200 whitespace-nowrap">
                          {ACC_ASSET_EVENT_LABELS_FA[evt.eventType] || evt.eventType}
                        </td>
                        <td
                          className={`p-2 font-mono tabular-nums whitespace-nowrap ${
                            evt.amountRial < 0 ? 'text-rose-300' : 'text-emerald-300'
                          }`}
                          dir="ltr"
                        >
                          {evt.amountRial !== 0 ? formatWithCommas(evt.amountRial) : '—'}
                        </td>
                        <td className="p-2 font-mono text-sky-300" dir="ltr">
                          {evt.voucherNo ? toPersianDigits(evt.voucherNo) : '—'}
                        </td>
                        <td className="p-2 text-slate-300">{evt.description}</td>
                        <td className="p-2 text-slate-400 whitespace-nowrap">{evt.createdBy}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Depreciation Run History */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-2.5">
            <h4 className="font-black text-white">
              سوابق اسناد استهلاک ثبت‌شده ({toPersianDigits(card.depreciationRuns.length)})
            </h4>
            <div className="overflow-x-auto max-h-[190px] overflow-y-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2">سال / ماه</th>
                    <th className="p-2">دوره</th>
                    <th className="p-2">مبلغ استهلاک</th>
                    <th className="p-2">شماره سند</th>
                    <th className="p-2">ثبت‌کننده</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {card.depreciationRuns.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-slate-500">
                        هنوز استهلاکی برای این دارایی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    card.depreciationRuns.map((r) => (
                      <tr key={r.id}>
                        <td className="p-2 font-mono text-slate-200" dir="ltr">
                          {r.jalaliYear ? `${r.jalaliYear}/` : ''}
                          {String(r.jalaliMonth).padStart(2, '0')}
                        </td>
                        <td className="p-2 text-slate-400">{r.periodId}</td>
                        <td className="p-2 font-mono tabular-nums text-amber-300" dir="ltr">
                          {formatWithCommas(r.depreciationAmount)}
                        </td>
                        <td className="p-2 font-mono text-sky-300" dir="ltr">
                          {r.journalVoucherNo ? toPersianDigits(r.journalVoucherNo) : '—'}
                        </td>
                        <td className="p-2 text-slate-400">{r.postedBy}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </UnifiedModal>
  );
};
