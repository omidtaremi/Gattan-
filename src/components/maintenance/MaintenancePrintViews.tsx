/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Printer, X } from 'lucide-react';
import type {
  AppDatabase,
  MaintenanceAsset,
  MaintenancePmPlan,
  MaintenanceSparePart,
  MaintenanceWorkOrder,
} from '../../types';
import {
  ASSET_STATUS_LABELS,
  CRITICALITY_LABELS,
  PART_MOVEMENT_LABELS,
  PM_CADENCE_LABELS,
  URGENCY_LABELS,
  WO_SOURCE_LABELS,
  WO_STATUS_LABELS,
  checkAssetWarranty,
  computeMaintenanceKpis,
  formatMinutesAsHoursFa,
  getLowStockSpareParts,
  getPeriodMaintenanceSlice,
} from '../../utils/maintenanceEngine';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';

export type MaintenancePrintJob =
  | { type: 'work_order'; workOrder: MaintenanceWorkOrder }
  | { type: 'asset_history'; asset: MaintenanceAsset }
  | { type: 'pm_checklist'; plan: MaintenancePmPlan }
  | { type: 'daily_technician'; technicianName?: string; date?: string }
  | { type: 'spare_parts_report' }
  | { type: 'management_kpi_report' };

interface MaintenancePrintOverlayProps {
  job: MaintenancePrintJob;
  db: AppDatabase;
  periodId: string;
  periodName: string;
  onClose: () => void;
}

export const MaintenancePrintOverlay: React.FC<MaintenancePrintOverlayProps> = ({
  job,
  db,
  periodId,
  periodName,
  onClose,
}) => {
  const slice = getPeriodMaintenanceSlice(db, periodId);
  const deptName = (id?: string) =>
    slice.departments.find((d) => d.id === id)?.name || '—';
  const catName = (id?: string) =>
    slice.categories.find((c) => c.id === id)?.name || '—';
  const assetById = (id?: string) =>
    slice.assets.find((a) => a.id === id);
  const printDate = getTodayJalali();

  const titles: Record<MaintenancePrintJob['type'], string> = {
    work_order: 'برگه دستور کار تعمیرات و نگهداری (نت)',
    asset_history: 'کارت سابقه و شناسنامه فنی تجهیز',
    pm_checklist: 'چک‌لیست نگهداری پیشگیرانه (PM)',
    daily_technician: 'برگه کار روزانه مسئول نت',
    spare_parts_report: 'گزارش موجودی، کمبود و مصرف قطعات یدکی',
    management_kpi_report: 'گزارش مدیریتی هزینه‌ها و شاخص‌های کلیدی نت (KPI)',
  };

  return (
    <div className="fixed inset-0 z-[100] bg-slate-900/70 backdrop-blur-sm overflow-y-auto p-4 print:static print:inset-auto print:bg-white print:p-0 print:overflow-visible">
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 12mm; }
          body * { visibility: hidden; }
          #gatan-cmms-print-root, #gatan-cmms-print-root * { visibility: visible; }
          #gatan-cmms-print-root {
            position: absolute;
            inset: 0;
            width: 100%;
            background: white !important;
            color: black !important;
            box-shadow: none !important;
            border: none !important;
          }
        }
      `}</style>

      {/* Toolbar — hidden when printing */}
      <div className="max-w-[210mm] mx-auto mb-3 flex items-center justify-between bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 shadow-sm print:hidden">
        <div className="text-sm font-black text-slate-800 dark:text-zinc-100">
          پیش‌نمایش چاپ A4: {titles[job.type]}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            <span>چاپ فرم</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-bold flex items-center gap-1 cursor-pointer"
          >
            <X className="h-4 w-4" />
            <span>بستن</span>
          </button>
        </div>
      </div>

      {/* A4 Sheet */}
      <div
        id="gatan-cmms-print-root"
        dir="rtl"
        className="max-w-[210mm] min-h-[297mm] mx-auto bg-white text-slate-900 p-8 shadow-xl border border-slate-200 rounded-lg print:rounded-none print:shadow-none print:border-none print:p-0 text-[12px] leading-6"
      >
        {/* Standard Gattan Header */}
        <div className="border-b-2 border-slate-800 pb-3 mb-5 flex items-start justify-between">
          <div>
            <div className="text-base font-black text-slate-900">
              مجموعه نان، شیرینی و کافه گاتان
            </div>
            <div className="text-sm font-bold text-slate-700 mt-0.5">
              {titles[job.type]}
            </div>
          </div>
          <div className="text-left text-[11px] text-slate-700 space-y-0.5 tabular-nums">
            <div>
              <span className="font-bold">دوره مالی: </span>
              {periodName}
            </div>
            <div>
              <span className="font-bold">تاریخ چاپ: </span>
              {toPersianDigits(printDate)}
            </div>
          </div>
        </div>

        {/* Body per template */}
        {job.type === 'work_order' && (() => {
          const wo = job.workOrder;
          const asset = assetById(wo.assetId);
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-3 border border-slate-400 rounded-lg p-3">
                <div><strong>شماره دستور کار:</strong> <span className="tabular-nums">{toPersianDigits(wo.workOrderNumber || wo.id)}</span></div>
                <div><strong>نوع:</strong> {WO_SOURCE_LABELS[wo.source]}</div>
                <div><strong>وضعیت:</strong> {WO_STATUS_LABELS[wo.status]}</div>
                <div><strong>فوریت:</strong> {URGENCY_LABELS[wo.urgency]}</div>
                <div><strong>بخش / دپارتمان:</strong> {deptName(wo.departmentId || asset?.departmentId)}</div>
                <div><strong>تاریخ برنامه‌ریزی:</strong> <span className="tabular-nums">{toPersianDigits(wo.scheduledDate || '—')}</span></div>
                <div className="col-span-2"><strong>تجهیز:</strong> {asset ? `${asset.name} (${toPersianDigits(asset.assetCode)})` : '—'}</div>
                <div><strong>تکنسین / پیمانکار:</strong> {wo.assignedTechnicianName || wo.vendorName || '—'}</div>
              </div>

              <div className="border border-slate-400 rounded-lg p-3">
                <div className="font-black mb-1 border-b border-slate-200 pb-1">شرح ایراد / درخواست</div>
                <div className="font-bold text-slate-800">{wo.title}</div>
                <p className="mt-1 whitespace-pre-wrap">{wo.problemDescription || '—'}</p>
              </div>

              <div className="border border-slate-400 rounded-lg p-3 min-h-[85px]">
                <div className="font-black mb-1 border-b border-slate-200 pb-1">اقدامات انجام‌شده و گزارش فنی</div>
                <p className="whitespace-pre-wrap">{wo.actionTaken || ' '}</p>
                <div className="mt-3 pt-2 border-t border-slate-200 grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                  <div><strong>زمان توقف:</strong> {toPersianDigits(formatMinutesAsHoursFa(wo.downtimeMinutes))}</div>
                  <div><strong>مدت تعمیر:</strong> {toPersianDigits(formatMinutesAsHoursFa(wo.repairDurationMinutes))}</div>
                  <div><strong>تأیید سرپرست:</strong> {wo.approvedBySupervisor ? `تأیید شده (${wo.supervisorApprovedBy || ''})` : 'در انتظار'}</div>
                </div>
              </div>

              {Array.isArray(wo.checklistItems) && wo.checklistItems.length > 0 && (
                <div>
                  <div className="font-black mb-1.5">چک‌لیست اجرایی</div>
                  <table className="w-full border-collapse border border-slate-400 text-[11px]">
                    <thead>
                      <tr className="bg-slate-100">
                        <th className="border border-slate-400 p-1.5 w-10">ردیف</th>
                        <th className="border border-slate-400 p-1.5 text-right">شرح آیتم</th>
                        <th className="border border-slate-400 p-1.5 w-16">انجام شد</th>
                        <th className="border border-slate-400 p-1.5 w-44 text-right">یادداشت</th>
                      </tr>
                    </thead>
                    <tbody>
                      {wo.checklistItems.map((it, idx) => (
                        <tr key={it.id}>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(idx + 1)}</td>
                          <td className="border border-slate-400 p-1.5">{it.title}</td>
                          <td className="border border-slate-400 p-1.5 text-center font-bold">{it.checked ? '☑' : '☐'}</td>
                          <td className="border border-slate-400 p-1.5">{it.note || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div>
                <div className="font-black mb-1.5">قطعات یدکی مصرف‌شده</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5 w-10">ردیف</th>
                      <th className="border border-slate-400 p-1.5 text-right">نام قطعه</th>
                      <th className="border border-slate-400 p-1.5 w-20">مقدار</th>
                      <th className="border border-slate-400 p-1.5 w-28">بهای واحد (ریال)</th>
                      <th className="border border-slate-400 p-1.5 w-28">جمع کل (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wo.consumedParts.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="border border-slate-400 p-2 text-center text-slate-500">
                          قطعه مصرفی ثبت نشده است.
                        </td>
                      </tr>
                    ) : (
                      wo.consumedParts.map((p, idx) => (
                        <tr key={p.id}>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(idx + 1)}</td>
                          <td className="border border-slate-400 p-1.5">{p.partName}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(p.quantity)} {p.unit || ''}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(p.unitCost)}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums font-bold">{formatWithCommas(p.totalCost)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-4 gap-2 border border-slate-400 rounded-lg p-3 bg-slate-50 tabular-nums text-[11px]">
                <div><strong>هزینه قطعات:</strong> {formatWithCommas(wo.partsCost)} ریال</div>
                <div><strong>دستمزد داخلی:</strong> {formatWithCommas(wo.laborCost)} ریال</div>
                <div><strong>هزینه پیمانکار:</strong> {formatWithCommas(wo.vendorCost)} ریال</div>
                <div className="font-black text-slate-900"><strong>جمع کل:</strong> {formatWithCommas(wo.totalCost)} ریال</div>
              </div>

              <div className="grid grid-cols-3 gap-6 pt-12 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">امضا مسئول نت</div>
                <div className="border-t border-slate-700 pt-2 font-bold">امضا سرپرست بخش</div>
                <div className="border-t border-slate-700 pt-2 font-bold">امضا مدیریت مجموعه</div>
              </div>
            </div>
          );
        })()}

        {job.type === 'asset_history' && (() => {
          const asset = job.asset;
          const warranty = checkAssetWarranty(asset);
          const wos = slice.workOrders.filter((w) => w.assetId === asset.id && w.status !== 'cancelled');
          const pms = slice.pmPlans.filter((p) => p.assetId === asset.id || (p.categoryId && p.categoryId === asset.categoryId));
          const totalCost = wos.reduce((s, w) => s + Number(w.totalCost || 0), 0);
          const totalDowntime = wos.reduce((s, w) => s + Number(w.downtimeMinutes || 0), 0);
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-2.5 border border-slate-400 rounded-lg p-3 text-[11px]">
                <div><strong>کد اموال:</strong> <span className="tabular-nums font-bold">{toPersianDigits(asset.assetCode)}</span></div>
                <div className="col-span-2"><strong>نام تجهیز:</strong> <span className="font-bold">{asset.name}</span></div>
                <div><strong>دسته‌بندی:</strong> {catName(asset.categoryId)}</div>
                <div><strong>بخش / دپارتمان:</strong> {deptName(asset.departmentId)}</div>
                <div><strong>درجه بحرانی:</strong> {CRITICALITY_LABELS[asset.criticality]}</div>
                <div><strong>مدل:</strong> {asset.model || '—'}</div>
                <div><strong>شماره سریال:</strong> <span className="tabular-nums">{asset.serialNumber || '—'}</span></div>
                <div><strong>وضعیت فعلی:</strong> {ASSET_STATUS_LABELS[asset.status]}</div>
                <div><strong>تاریخ خرید:</strong> <span className="tabular-nums">{toPersianDigits(asset.purchaseDate || '—')}</span></div>
                <div><strong>پایان گارانتی:</strong> <span className="tabular-nums">{toPersianDigits(asset.warrantyEndDate || '—')} {warranty.isActive ? '(معتبر)' : ''}</span></div>
                <div><strong>نمایندگی:</strong> {asset.vendorName || '—'}</div>
              </div>

              <div className="grid grid-cols-3 gap-3 bg-slate-50 border border-slate-400 rounded-lg p-3 text-center tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-600">تعداد دستورات کار دوره</div>
                  <div className="text-base font-black">{toPersianDigits(wos.length)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-600">مجموع زمان توقف</div>
                  <div className="text-base font-black">{toPersianDigits(formatMinutesAsHoursFa(totalDowntime))}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-600">هزینه کل تعمیرات دوره</div>
                  <div className="text-base font-black">{formatWithCommas(totalCost)} ریال</div>
                </div>
              </div>

              <div>
                <div className="font-black mb-1.5">سوابق خرابی و دستورات کار در این دوره</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5">شماره</th>
                      <th className="border border-slate-400 p-1.5">نوع</th>
                      <th className="border border-slate-400 p-1.5 text-right">عنوان / شرح</th>
                      <th className="border border-slate-400 p-1.5">وضعیت</th>
                      <th className="border border-slate-400 p-1.5">توقف</th>
                      <th className="border border-slate-400 p-1.5">هزینه (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wos.length === 0 ? (
                      <tr><td colSpan={6} className="border border-slate-400 p-2 text-center text-slate-500">سابقه‌ای در این دوره ثبت نشده است.</td></tr>
                    ) : wos.map((w) => (
                      <tr key={w.id}>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(w.workOrderNumber || w.id)}</td>
                        <td className="border border-slate-400 p-1.5 text-center">{WO_SOURCE_LABELS[w.source]}</td>
                        <td className="border border-slate-400 p-1.5">{w.title}</td>
                        <td className="border border-slate-400 p-1.5 text-center">{WO_STATUS_LABELS[w.status]}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(w.downtimeMinutes || 0)} د</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(w.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="font-black mb-1.5">برنامه‌های PM مرتبط</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5">کد</th>
                      <th className="border border-slate-400 p-1.5 text-right">عنوان برنامه</th>
                      <th className="border border-slate-400 p-1.5">تناوب</th>
                      <th className="border border-slate-400 p-1.5">سررسید بعدی</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pms.length === 0 ? (
                      <tr><td colSpan={4} className="border border-slate-400 p-2 text-center text-slate-500">برنامه PM تعریف نشده است.</td></tr>
                    ) : pms.map((p) => (
                      <tr key={p.id}>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{p.code}</td>
                        <td className="border border-slate-400 p-1.5">{p.title}</td>
                        <td className="border border-slate-400 p-1.5 text-center">{PM_CADENCE_LABELS[p.cadence]}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(p.nextDueDate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">مسئول تعمیرات و نگهداری (نت)</div>
                <div className="border-t border-slate-700 pt-2 font-bold">مدیریت مجموعه</div>
              </div>
            </div>
          );
        })()}

        {job.type === 'pm_checklist' && (() => {
          const plan = job.plan;
          const asset = assetById(plan.assetId);
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-2.5 border border-slate-400 rounded-lg p-3 text-[11px]">
                <div><strong>کد برنامه:</strong> <span className="tabular-nums font-bold">{plan.code}</span></div>
                <div className="col-span-2"><strong>عنوان:</strong> <span className="font-bold">{plan.title}</span></div>
                <div><strong>تجهیز:</strong> {asset ? `${asset.name} (${toPersianDigits(asset.assetCode)})` : catName(plan.categoryId)}</div>
                <div><strong>تناوب:</strong> {PM_CADENCE_LABELS[plan.cadence]}</div>
                <div><strong>تاریخ سررسید:</strong> <span className="tabular-nums">{toPersianDigits(plan.nextDueDate)}</span></div>
                <div><strong>بخش:</strong> {deptName(plan.departmentId || asset?.departmentId)}</div>
                <div><strong>مدت تخمینی:</strong> {toPersianDigits(plan.estimatedMinutes || 30)} دقیقه</div>
                <div><strong>مسئول:</strong> {plan.assignedTechnicianName || '—'}</div>
              </div>

              <table className="w-full border-collapse border border-slate-400 text-[11.5px]">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-slate-400 p-2 w-10">ردیف</th>
                    <th className="border border-slate-400 p-2 text-right">آیتم بازرسی و سرویس</th>
                    <th className="border border-slate-400 p-2 w-14">بحرانی</th>
                    <th className="border border-slate-400 p-2 w-16">سالم</th>
                    <th className="border border-slate-400 p-2 w-16">ایراد</th>
                    <th className="border border-slate-400 p-2 w-44 text-right">توضیحات / اقدام اصلاحی</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.checklist.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="border border-slate-400 p-2 text-center tabular-nums">{toPersianDigits(idx + 1)}</td>
                      <td className="border border-slate-400 p-2">{item.title}</td>
                      <td className="border border-slate-400 p-2 text-center">{item.isCritical ? '★' : '—'}</td>
                      <td className="border border-slate-400 p-2 text-center text-base">☐</td>
                      <td className="border border-slate-400 p-2 text-center text-base">☐</td>
                      <td className="border border-slate-400 p-2 h-10"></td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="border border-slate-400 rounded-lg p-3 min-h-[70px]">
                <div className="font-bold text-[11px] mb-1">جمع‌بندی و قطعات مصرفی:</div>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">امضا اجراکننده (مسئول نت)</div>
                <div className="border-t border-slate-700 pt-2 font-bold">تأیید سرپرست بخش</div>
              </div>
            </div>
          );
        })()}

        {job.type === 'daily_technician' && (() => {
          const openWOs = slice.workOrders.filter((w) => w.status !== 'closed' && w.status !== 'cancelled');
          const duePms = slice.pmPlans.filter((p) => p.isActive !== false);
          return (
            <div className="space-y-5">
              <div className="flex justify-between border border-slate-400 rounded-lg p-3 text-[11px]">
                <div><strong>تکنسین / مسئول نت:</strong> {job.technicianName || 'همه مسئولین نت'}</div>
                <div><strong>تاریخ برنامه:</strong> <span className="tabular-nums">{toPersianDigits(job.date || printDate)}</span></div>
              </div>

              <div>
                <div className="font-black mb-1.5">دستورات کار باز و فوری ({toPersianDigits(openWOs.length)})</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5 w-8">✓</th>
                      <th className="border border-slate-400 p-1.5">شماره</th>
                      <th className="border border-slate-400 p-1.5">فوریت</th>
                      <th className="border border-slate-400 p-1.5 text-right">تجهیز و بخش</th>
                      <th className="border border-slate-400 p-1.5 text-right">شرح کار</th>
                      <th className="border border-slate-400 p-1.5 w-32">وضعیت / یادداشت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openWOs.length === 0 ? (
                      <tr><td colSpan={6} className="border border-slate-400 p-2 text-center text-slate-500">دستور کار بازی ثبت نشده است.</td></tr>
                    ) : openWOs.map((wo) => {
                      const asset = assetById(wo.assetId);
                      return (
                        <tr key={wo.id}>
                          <td className="border border-slate-400 p-1.5 text-center text-base">☐</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(wo.workOrderNumber || wo.id)}</td>
                          <td className="border border-slate-400 p-1.5 text-center font-bold">{URGENCY_LABELS[wo.urgency]}</td>
                          <td className="border border-slate-400 p-1.5">{asset?.name || '—'} · {deptName(wo.departmentId || asset?.departmentId)}</td>
                          <td className="border border-slate-400 p-1.5">{wo.title}</td>
                          <td className="border border-slate-400 p-1.5">{WO_STATUS_LABELS[wo.status]}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="font-black mb-1.5">برنامه‌های نگهداری پیشگیرانه فعال ({toPersianDigits(duePms.length)})</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5 w-8">✓</th>
                      <th className="border border-slate-400 p-1.5">کد</th>
                      <th className="border border-slate-400 p-1.5 text-right">عنوان سرویس</th>
                      <th className="border border-slate-400 p-1.5">تناوب</th>
                      <th className="border border-slate-400 p-1.5">سررسید</th>
                    </tr>
                  </thead>
                  <tbody>
                    {duePms.map((p) => (
                      <tr key={p.id}>
                        <td className="border border-slate-400 p-1.5 text-center text-base">☐</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{p.code}</td>
                        <td className="border border-slate-400 p-1.5">{p.title}</td>
                        <td className="border border-slate-400 p-1.5 text-center">{PM_CADENCE_LABELS[p.cadence]}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(p.nextDueDate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">مسئول نت</div>
                <div className="border-t border-slate-700 pt-2 font-bold">تحویل‌گیرنده گزارش (مدیریت)</div>
              </div>
            </div>
          );
        })()}

        {job.type === 'spare_parts_report' && (() => {
          const lowStock = getLowStockSpareParts(slice.spareParts);
          const totalValue = slice.spareParts.reduce(
            (s, p) => s + Math.round(Number(p.currentStock || 0) * Number(p.unitCost || 0)),
            0
          );
          const partNameById = (id: string) =>
            slice.spareParts.find((p: MaintenanceSparePart) => p.id === id)?.name || id;
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-3 gap-3 border border-slate-400 rounded-lg p-3 bg-slate-50 text-center tabular-nums">
                <div>
                  <div className="text-[10px]">تعداد اقلام قطعه یدکی</div>
                  <div className="text-base font-black">{toPersianDigits(slice.spareParts.length)}</div>
                </div>
                <div>
                  <div className="text-[10px]">اقلام نیازمند سفارش (کسری)</div>
                  <div className="text-base font-black text-rose-700">{toPersianDigits(lowStock.length)}</div>
                </div>
                <div>
                  <div className="text-[10px]">ارزش کل موجودی دوره</div>
                  <div className="text-base font-black">{formatWithCommas(totalValue)} ریال</div>
                </div>
              </div>

              <div>
                <div className="font-black mb-1.5">موجودی قطعات یدکی</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5">کد</th>
                      <th className="border border-slate-400 p-1.5 text-right">نام قطعه</th>
                      <th className="border border-slate-400 p-1.5">موجودی</th>
                      <th className="border border-slate-400 p-1.5">نقطه سفارش</th>
                      <th className="border border-slate-400 p-1.5">بهای واحد</th>
                      <th className="border border-slate-400 p-1.5">ارزش کل (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slice.spareParts.map((p) => {
                      const isLow = Number(p.currentStock) <= Number(p.reorderPoint);
                      return (
                        <tr key={p.id} className={isLow ? 'bg-rose-50' : ''}>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{p.code}</td>
                          <td className="border border-slate-400 p-1.5">{p.name}{isLow ? ' (کمبود)' : ''}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums font-bold">{toPersianDigits(p.currentStock)} {p.unit}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(p.reorderPoint)}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(p.unitCost)}</td>
                          <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(Math.round(p.currentStock * p.unitCost))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="font-black mb-1.5">گردش و مصرف قطعات دوره (آخرین ۴۰ ردیف)</div>
                <table className="w-full border-collapse border border-slate-400 text-[10.5px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1">تاریخ</th>
                      <th className="border border-slate-400 p-1 text-right">قطعه</th>
                      <th className="border border-slate-400 p-1">نوع حرکت</th>
                      <th className="border border-slate-400 p-1">مقدار</th>
                      <th className="border border-slate-400 p-1">مبلغ (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slice.partMovements.slice(-40).reverse().map((m) => (
                      <tr key={m.id}>
                        <td className="border border-slate-400 p-1 text-center tabular-nums">{toPersianDigits(m.date)}</td>
                        <td className="border border-slate-400 p-1">{partNameById(m.sparePartId)}</td>
                        <td className="border border-slate-400 p-1 text-center">{PART_MOVEMENT_LABELS[m.type]}</td>
                        <td className="border border-slate-400 p-1 text-center tabular-nums">{toPersianDigits(m.quantity)}</td>
                        <td className="border border-slate-400 p-1 text-center tabular-nums">{formatWithCommas(m.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">انباردار / مسئول نت</div>
                <div className="border-t border-slate-700 pt-2 font-bold">مدیریت مجموعه</div>
              </div>
            </div>
          );
        })()}

        {job.type === 'management_kpi_report' && (() => {
          const kpi = computeMaintenanceKpis(db, periodId);
          return (
            <div className="space-y-5">
              <div className="grid grid-cols-4 gap-2.5 border border-slate-400 rounded-lg p-3 bg-slate-50 text-center tabular-nums text-[11px]">
                <div><div className="text-[10px]">انطباق PM</div><div className="text-base font-black">{toPersianDigits(kpi.pmCompliancePercent)}٪</div></div>
                <div><div className="text-[10px]">مجموع توقف (ساعت)</div><div className="text-base font-black">{toPersianDigits(kpi.totalDowntimeHours)}</div></div>
                <div><div className="text-[10px]">دستور کار باز / بسته</div><div className="text-base font-black">{toPersianDigits(kpi.openWorkOrdersCount)} / {toPersianDigits(kpi.closedWorkOrdersCount)}</div></div>
                <div><div className="text-[10px]">هزینه کل نت (ریال)</div><div className="text-base font-black">{formatWithCommas(kpi.totalCost)}</div></div>
              </div>

              <div>
                <div className="font-black mb-1.5">هزینه و زمان توقف به تفکیک بخش (دپارتمان)</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5 text-right">بخش</th>
                      <th className="border border-slate-400 p-1.5">تعداد دستور کار</th>
                      <th className="border border-slate-400 p-1.5">توقف (ساعت)</th>
                      <th className="border border-slate-400 p-1.5">قطعات (ریال)</th>
                      <th className="border border-slate-400 p-1.5">پیمانکار (ریال)</th>
                      <th className="border border-slate-400 p-1.5">جمع کل (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kpi.byDepartment.length === 0 ? (
                      <tr><td colSpan={6} className="border border-slate-400 p-2 text-center text-slate-500">داده‌ای در این دوره ثبت نشده است.</td></tr>
                    ) : kpi.byDepartment.map((d) => (
                      <tr key={d.departmentId}>
                        <td className="border border-slate-400 p-1.5 font-bold">{d.departmentName}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(d.workOrderCount)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(d.downtimeHours)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(d.partsCost)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{formatWithCommas(d.vendorCost)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums font-bold">{formatWithCommas(d.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div>
                <div className="font-black mb-1.5">پرهزینه‌ترین تجهیزات دوره</div>
                <table className="w-full border-collapse border border-slate-400 text-[11px]">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-400 p-1.5">کد اموال</th>
                      <th className="border border-slate-400 p-1.5 text-right">نام تجهیز</th>
                      <th className="border border-slate-400 p-1.5">بخش</th>
                      <th className="border border-slate-400 p-1.5">دفعات خرابی</th>
                      <th className="border border-slate-400 p-1.5">توقف (ساعت)</th>
                      <th className="border border-slate-400 p-1.5">هزینه کل (ریال)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kpi.topAssetsByCost.length === 0 ? (
                      <tr><td colSpan={6} className="border border-slate-400 p-2 text-center text-slate-500">هزینه‌ای ثبت نشده است.</td></tr>
                    ) : kpi.topAssetsByCost.map((a) => (
                      <tr key={a.assetId}>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(a.assetCode)}</td>
                        <td className="border border-slate-400 p-1.5">{a.assetName}</td>
                        <td className="border border-slate-400 p-1.5 text-center">{a.departmentName}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(a.failureCount)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums">{toPersianDigits(a.downtimeHours)}</td>
                        <td className="border border-slate-400 p-1.5 text-center tabular-nums font-bold">{formatWithCommas(a.totalCost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-2 gap-8 pt-10 text-center text-[11px]">
                <div className="border-t border-slate-700 pt-2 font-bold">مدیر تعمیرات و نگهداری</div>
                <div className="border-t border-slate-700 pt-2 font-bold">مدیریت ارشد مجموعه گاتان</div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
};
