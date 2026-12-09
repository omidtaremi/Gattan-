/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش جدول پرسنل سامان (`personel`)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Eye, RefreshCw, Search, UserCheck, Users } from 'lucide-react';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import { fetchSamanPersonel } from '../../services/samanService';
import type { SamanPersonelRecord, SamanPersonelReportResponse } from '../../shared/samanAccounting';

interface SamanPersonnelReportPanelProps {
  activeBranchId: string;
}

const PERSONEL_FIELD_LABELS_FA: Record<string, string> = {
  id: 'شناسه (ID)',
  code: 'کد پرسنلی',
  percode: 'کد پرسنلی',
  personcode: 'کد پرسنلی',
  personalcode: 'کد پرسنلی',
  name: 'نام',
  fname: 'نام',
  firstname: 'نام',
  lname: 'نام خانوادگی',
  lastname: 'نام خانوادگی',
  family: 'نام خانوادگی',
  fullname: 'نام و نام خانوادگی',
  father: 'نام پدر',
  fathername: 'نام پدر',
  nationalcode: 'کد ملی',
  codemeli: 'کد ملی',
  melicode: 'کد ملی',
  shmeli: 'کد ملی',
  shsh: 'شماره شناسنامه',
  idnumber: 'شماره شناسنامه',
  birthdate: 'تاریخ تولد',
  birth: 'تاریخ تولد',
  hiredate: 'تاریخ استخدام',
  startdate: 'تاریخ شروع کار',
  enddate: 'تاریخ ترک کار',
  mobile: 'موبایل',
  cell: 'موبایل',
  tel: 'تلفن',
  phone: 'تلفن',
  address: 'آدرس',
  addr: 'آدرس',
  email: 'ایمیل',
  job: 'سمت / شغل',
  post: 'سمت',
  position: 'سمت',
  positiontitle: 'سمت',
  semat: 'سمت',
  department: 'واحد / بخش',
  unit: 'واحد',
  vahed: 'واحد',
  section: 'بخش',
  bime: 'شماره بیمه',
  bimeno: 'شماره بیمه',
  insuranceno: 'شماره بیمه',
  insurance: 'بیمه',
  bank: 'بانک',
  bankname: 'نام بانک',
  hesab: 'شماره حساب',
  accountno: 'شماره حساب',
  cardno: 'شماره کارت',
  shaba: 'شماره شبا',
  sheba: 'شماره شبا',
  education: 'تحصیلات',
  madrak: 'مدرک تحصیلی',
  marital: 'وضعیت تأهل',
  married: 'وضعیت تأهل',
  children: 'تعداد فرزند',
  childcount: 'تعداد فرزند',
  salary: 'حقوق پایه',
  hoghoogh: 'حقوق',
  active: 'فعال',
  isactive: 'وضعیت فعال',
  status: 'وضعیت',
  note: 'توضیحات',
  notes: 'توضیحات',
  sharh: 'شرح / توضیحات',
  description: 'توضیحات',
};

function formatRawFieldValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') return val ? 'بله' : 'خیر';
  if (typeof val === 'number') return toPersianDigits(val.toLocaleString('en-US'));
  if (typeof val === 'object') return toPersianDigits(JSON.stringify(val));
  const str = String(val).trim();
  return str ? toPersianDigits(str) : '—';
}

function getPersianLabelForField(key: string): string {
  const norm = key.trim().toLowerCase().replace(/[\s_-]+/g, '');
  return PERSONEL_FIELD_LABELS_FA[norm] || key;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

export const SamanPersonnelReportPanel: React.FC<SamanPersonnelReportPanelProps> = ({
  activeBranchId,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanPersonelReportResponse | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [selectedPerson, setSelectedPerson] = useState<SamanPersonelRecord | null>(null);
  const [showEmptyFields, setShowEmptyFields] = useState(false);

  const loadPersonel = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanPersonel(
        {
          search: search.trim() || undefined,
          statusFilter,
        },
        activeBranchId
      );
      setData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش پرسنل سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, search, statusFilter, feedback]);

  useEffect(() => {
    void loadPersonel();
  }, [loadPersonel]);

  const handleExportCsv = () => {
    const recs = data?.records || [];
    if (recs.length === 0) {
      feedback.warning('رکوردی برای خروجی وجود ندارد.');
      return;
    }
    downloadCsv(
      `saman-personel-${activeBranchId}.csv`,
      ['شناسه', 'کد پرسنلی', 'نام و نام خانوادگی', 'کد ملی', 'تلفن / موبایل', 'سمت', 'واحد / بخش', 'وضعیت'],
      recs.map((r) => [
        r.personelId,
        r.personelCode || '',
        r.fullName,
        r.nationalCode || '',
        r.mobile || '',
        r.positionTitle || '',
        r.department || '',
        r.isActive === false ? 'غیرفعال' : r.isActive === true ? 'فعال' : 'نامشخص',
      ])
    );
  };

  const selectedRawEntries = useMemo(() => {
    if (!selectedPerson?.rawPayload) return [];
    return Object.entries(selectedPerson.rawPayload).filter(([, val]) => {
      if (showEmptyFields) return true;
      if (val === null || val === undefined) return false;
      if (typeof val === 'string' && val.trim() === '') return false;
      return true;
    });
  }, [selectedPerson, showEmptyFields]);

  const records = data?.records || [];

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'کل پرسنل منتقل‌شده از سامان',
            value: toPersianDigits(String(data?.counts.total ?? 0)),
            tone: 'info',
          },
          {
            label: 'فعال / بدون محدودیت',
            value: toPersianDigits(String(data?.counts.active ?? 0)),
            tone: 'success',
          },
          {
            label: 'غیرفعال',
            value: toPersianDigits(String(data?.counts.inactive ?? 0)),
            tone: 'default',
          },
        ]}
      />

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                گزارش جدول پرسنل سامان (personel)
              </h3>
              <p className="text-[11px] text-slate-500">
                برای مشاهده کامل تمامی فیلدهای ثبت‌شده هر پرسنل در سامان، روی ردیف مورد نظر کلیک کنید.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadPersonel()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="sm:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس نام، کد پرسنلی، کد ملی، موبایل، سمت..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="all">همه وضعیت‌ها</option>
            <option value="active">فقط فعال</option>
            <option value="inactive">فقط غیرفعال</option>
          </select>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2.5 px-3 text-center font-black">#</th>
                <th className="py-2.5 px-3 text-right font-black">شناسه (id)</th>
                <th className="py-2.5 px-3 text-right font-black">کد پرسنلی</th>
                <th className="py-2.5 px-3 text-right font-black">نام و نام خانوادگی</th>
                <th className="py-2.5 px-3 text-right font-black">کد ملی</th>
                <th className="py-2.5 px-3 text-right font-black">موبایل / تلفن</th>
                <th className="py-2.5 px-3 text-right font-black">سمت</th>
                <th className="py-2.5 px-3 text-right font-black">واحد / بخش</th>
                <th className="py-2.5 px-3 text-center font-black">وضعیت</th>
                <th className="py-2.5 px-3 text-center font-black">جزئیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {loading && records.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    در حال بارگذاری اطلاعات پرسنل سامان...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    رکوردی از جدول پرسنل سامان یافت نشد.
                  </td>
                </tr>
              ) : (
                records.map((rec, idx) => (
                  <tr
                    key={rec.personelId}
                    onClick={() => setSelectedPerson(rec)}
                    className="hover:bg-emerald-50/50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-3 text-center font-mono text-slate-400">
                      {toPersianDigits(String(idx + 1))}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400">
                      {toPersianDigits(rec.personelId)}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-800 dark:text-slate-200">
                      {rec.personelCode ? toPersianDigits(rec.personelCode) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-black text-slate-900 dark:text-slate-100">
                      {rec.fullName}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {rec.nationalCode ? toPersianDigits(rec.nationalCode) : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {rec.mobile ? toPersianDigits(rec.mobile) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {rec.positionTitle || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300">
                      {rec.department || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {rec.isActive === false ? (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                          غیرفعال
                        </span>
                      ) : rec.isActive === true ? (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          فعال
                        </span>
                      ) : (
                        <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-500/10 text-slate-500 border border-slate-500/20">
                          ثبت‌شده
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedPerson(rec);
                        }}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-500/10"
                        title="مشاهده تمام اطلاعات پرسنل"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Full Personnel Details Modal */}
      <UnifiedModal
        open={Boolean(selectedPerson)}
        onClose={() => setSelectedPerson(null)}
        title={
          selectedPerson
            ? `مشخصات کامل پرسنل سامان · ${selectedPerson.fullName}`
            : 'مشخصات پرسنل'
        }
        subtitle={
          selectedPerson
            ? `شناسه: ${toPersianDigits(selectedPerson.personelId)}${
                selectedPerson.personelCode ? ` · کد پرسنلی: ${toPersianDigits(selectedPerson.personelCode)}` : ''
              }`
            : ''
        }
        icon={<UserCheck className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
      >
        {selectedPerson && (
          <div className="space-y-4 text-xs">
            {/* Key Identity Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">نام و نام خانوادگی</div>
                <div className="font-black text-slate-900 dark:text-slate-100 mt-0.5">
                  {selectedPerson.fullName}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">کد پرسنلی / شناسه</div>
                <div className="font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {toPersianDigits(selectedPerson.personelCode || selectedPerson.personelId)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">کد ملی</div>
                <div className="font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {selectedPerson.nationalCode ? toPersianDigits(selectedPerson.nationalCode) : '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">تلفن / موبایل</div>
                <div className="font-mono font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {selectedPerson.mobile ? toPersianDigits(selectedPerson.mobile) : '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">سمت</div>
                <div className="font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {selectedPerson.positionTitle || '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">واحد / بخش</div>
                <div className="font-bold text-slate-800 dark:text-slate-200 mt-0.5">
                  {selectedPerson.department || '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">وضعیت</div>
                <div className="font-bold mt-0.5 text-slate-800 dark:text-slate-200">
                  {selectedPerson.isActive === false
                    ? 'غیرفعال'
                    : selectedPerson.isActive === true
                    ? 'فعال'
                    : 'ثبت‌شده'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">آخرین همگام‌سازی</div>
                <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mt-0.5">
                  {toPersianDigits(new Date(selectedPerson.syncedAt).toLocaleString('fa-IR'))}
                </div>
              </div>
            </div>

            {/* All Raw Fields from Saman personel table */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                <div className="font-black text-slate-800 dark:text-slate-100">
                  سایر اطلاعات دریافت‌شده از جدول personel سامان ({toPersianDigits(String(selectedRawEntries.length))} فیلد)
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showEmptyFields}
                    onChange={(e) => setShowEmptyFields(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  نمایش فیلدهای خالی
                </label>
              </div>
              {selectedRawEntries.length === 0 ? (
                <div className="py-8 text-center text-slate-400">
                  فیلد تکمیلی دیگری برای این پرسنل در آخرین همگام‌سازی دریافت نشده است. پس از بروزرسانی سرویس ویندوزی به نسخه ۱.۳.۱ و همگام‌سازی مجدد، تمامی ستون‌های جدول personel اینجا نمایش داده می‌شوند.
                </div>
              ) : (
                <div className="max-h-[45vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x sm:divide-x-reverse divide-slate-100 dark:divide-slate-800">
                    {selectedRawEntries.map(([fieldKey, fieldVal]) => (
                      <div
                        key={fieldKey}
                        className="px-3.5 py-2.5 flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800/70"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-700 dark:text-slate-200">
                            {getPersianLabelForField(fieldKey)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400 truncate">{fieldKey}</div>
                        </div>
                        <div className="font-mono text-left text-slate-900 dark:text-slate-100 break-all">
                          {formatRawFieldValue(fieldVal)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};

export default SamanPersonnelReportPanel;
