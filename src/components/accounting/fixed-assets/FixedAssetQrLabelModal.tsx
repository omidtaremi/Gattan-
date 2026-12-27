/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Printable QR Code Asset Tag Modal (safe React JSX rendering without raw HTML injection).
 */

import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, QrCode } from 'lucide-react';
import type { AccFixedAsset } from '../../../shared/accounting';
import type { Department } from '../../../types';
import { toPersianDigits } from '../../../utils/persianUtils';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { formatAllocationsSummary } from './fixedAssetUiUtils';

interface Props {
  open: boolean;
  asset: AccFixedAsset | null;
  departments: Department[];
  onClose: () => void;
}

export const FixedAssetQrLabelModal: React.FC<Props> = ({
  open,
  asset,
  departments,
  onClose,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!open || !asset) {
      setQrDataUrl('');
      setQrError(null);
      return;
    }
    const tag = asset.assetTag || asset.assetCode;
    const payload = JSON.stringify({
      type: 'GATTAN_FIXED_ASSET',
      tag,
      branch: asset.branchId,
      id: asset.id,
      date: asset.acquisitionDate,
    });
    QRCode.toDataURL(payload, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (active) {
          setQrDataUrl(url);
          setQrError(null);
        }
      })
      .catch(() => {
        if (active) {
          setQrError('خطا در تولید بارکد QR');
        }
      });
    return () => {
      active = false;
    };
  }, [open, asset]);

  const handlePrint = () => {
    window.print();
  };

  if (!asset) return null;
  const tag = asset.assetTag || asset.assetCode;

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="برچسب QR پلاک دارایی ثابت"
      subtitle={`کد پلاک: ${tag}`}
      icon={<QrCode className="w-5 h-5" />}
      maxWidth="md"
      footer={
        <div className="flex items-center justify-end gap-2">
          <ErpButton variant="secondary" size="sm" onClick={onClose}>
            بستن
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<Printer className="w-4 h-4" />}
            onClick={handlePrint}
            disabled={!qrDataUrl}
          >
            چاپ برچسب
          </ErpButton>
        </div>
      }
    >
      <div className="flex flex-col items-center py-2">
        <div className="w-full max-w-[340px] bg-white text-slate-900 border-2 border-slate-900 rounded-xl p-4 shadow-sm print:shadow-none print:border-black">
          <div className="flex items-center justify-between border-b border-slate-300 pb-2 mb-3">
            <div className="text-right min-w-0">
              <div className="text-[11px] font-bold text-slate-500">پلاک اموال و دارایی ثابت</div>
              <div className="text-sm font-black text-slate-900 truncate">{asset.title}</div>
            </div>
            <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 shrink-0" dir="ltr">
              {asset.branchId}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <div className="w-28 h-28 shrink-0 rounded-lg border border-slate-200 flex items-center justify-center bg-white p-1">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt={`QR ${tag}`} className="w-full h-full object-contain" />
              ) : qrError ? (
                <span className="text-[11px] text-rose-600 text-center">{qrError}</span>
              ) : (
                <span className="text-[11px] text-slate-400">در حال تولید...</span>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-1.5 text-right text-xs">
              <div>
                <div className="text-[10px] text-slate-500">کد پلاک یکتا</div>
                <div className="font-mono text-sm font-black text-slate-900 break-all" dir="ltr">
                  {tag}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">طبقه</div>
                <div className="font-bold text-slate-800 truncate">{asset.category}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">تاریخ خرید</div>
                <div className="font-bold text-slate-800" dir="ltr">
                  {toPersianDigits(asset.acquisitionDate)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">مرکز هزینه</div>
                <div className="font-bold text-slate-800 truncate">
                  {formatAllocationsSummary(asset, departments)}
                </div>
              </div>
            </div>
          </div>

          {asset.serialNumber && (
            <div className="mt-3 pt-2 border-t border-slate-200 flex items-center justify-between text-[11px]">
              <span className="text-slate-500">شماره سریال:</span>
              <span className="font-mono font-bold text-slate-800" dir="ltr">
                {asset.serialNumber}
              </span>
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-400 mt-3 text-center">
          با اسکن QR، شناسه یکتای دارایی و شعبه مالکیت جهت اموال‌گردانی سریع قابل شناسایی است.
        </p>
      </div>
    </UnifiedModal>
  );
};
