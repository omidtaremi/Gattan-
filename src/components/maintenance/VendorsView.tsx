/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Phone, Plus, Trash2, X } from 'lucide-react';
import type { AppDatabase, MaintenanceVendor } from '../../types';
import { computeMaintenanceKpis, getPeriodMaintenanceSlice } from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';

interface VendorsViewProps {
  db: AppDatabase;
  periodId: string;
  isPeriodLocked: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
}

export const VendorsView: React.FC<VendorsViewProps> = ({
  db,
  periodId,
  isPeriodLocked,
  onUpdateDatabase,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);
  const kpi = useMemo(() => computeMaintenanceKpis(db, periodId), [db, periodId]);

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [specialty, setSpecialty] = useState('برودت و سردخانه');
  const [phone, setPhone] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked || !name.trim()) return;
    const allVendors = Array.isArray(db.maintenanceVendors) ? [...db.maintenanceVendors] : [];
    const nextId = createSimpleIdGenerator(allVendors, 'mvn')();
    const vendor: MaintenanceVendor = {
      id: nextId,
      periodId,
      code: `VN-${String(slice.vendors.length + 1).padStart(3, '0')}`,
      name: name.trim(),
      specialty: specialty.trim() || 'عمومی',
      phone: phone.trim() || undefined,
      contactPerson: contactPerson.trim() || undefined,
      address: address.trim() || undefined,
      notes: notes.trim() || undefined,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    onUpdateDatabase({ ...db, maintenanceVendors: [...allVendors, vendor] });
    toast.success(`پیمانکار «${vendor.name}» ثبت شد.`);
    setShowForm(false);
    setName('');
    setPhone('');
    setContactPerson('');
    setAddress('');
    setNotes('');
  };

  const handleDelete = async (v: MaintenanceVendor) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف پیمانکار',
      message: `آیا «${v.name}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenanceVendors: (db.maintenanceVendors || []).filter((x) => x.id !== v.id),
    });
    toast.success('پیمانکار حذف شد.');
  };

  const spendMap = new Map<string, (typeof kpi.vendorSpend)[number]>(
    kpi.vendorSpend.map((s) => [s.vendorId, s])
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-600 dark:text-zinc-400">
          {toPersianDigits(slice.vendors.length)} پیمانکار و تعمیرکار بیرونی در دوره جاری
        </div>
        <button
          type="button"
          disabled={isPeriodLocked}
          onClick={() => setShowForm(true)}
          className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>ثبت پیمانکار جدید</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {slice.vendors.length === 0 ? (
          <div className="col-span-full bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl py-12 text-center text-xs text-slate-500">
            پیمانکاری در این دوره ثبت نشده است.
          </div>
        ) : slice.vendors.map((v) => {
          const stats = spendMap.get(v.id);
          return (
            <div key={v.id} className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex items-start justify-between">
                <div>
                  <div className="font-black text-slate-900 dark:text-zinc-100">{v.name}</div>
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-bold">{v.specialty}</div>
                </div>
                {!isPeriodLocked && (
                  <button type="button" onClick={() => handleDelete(v)} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              {v.phone && (
                <div className="flex items-center gap-1.5 text-slate-600 dark:text-zinc-300 tabular-nums">
                  <Phone className="h-3.5 w-3.5" />
                  <span>{toPersianDigits(v.phone)}</span>
                  {v.contactPerson && <span className="text-slate-400">· {v.contactPerson}</span>}
                </div>
              )}
              {v.address && <div className="text-[11px] text-slate-500">{v.address}</div>}
              <div className="pt-2 border-t border-slate-100 dark:border-zinc-800 flex items-center justify-between tabular-nums text-[11px]">
                <span className="text-slate-500">دستورات کار دوره: {toPersianDigits(stats?.workOrderCount || 0)}</span>
                <span className="font-black text-slate-800 dark:text-zinc-100">{formatWithCommas(stats?.totalCost || 0)} ریال</span>
              </div>
            </div>
          );
        })}
      </div>

      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSave} className="w-full max-w-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">ثبت پیمانکار / تعمیرکار بیرونی</h3>
              <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">نام پیمانکار / شرکت *</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">تخصص</label>
                <input value={specialty} onChange={(e) => setSpecialty(e.target.value)} placeholder="برودت، برق، فر، اسپرسو، تأسیسات..." className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">تلفن تماس</label>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
                </div>
                <div>
                  <label className="block font-bold mb-1">نام رابط</label>
                  <input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
                </div>
              </div>
              <div>
                <label className="block font-bold mb-1">آدرس</label>
                <input value={address} onChange={(e) => setAddress(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">توضیحات</label>
                <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer">ذخیره پیمانکار</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
