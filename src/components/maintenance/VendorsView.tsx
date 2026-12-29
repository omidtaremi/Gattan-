/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Phone, Trash2, Users } from 'lucide-react';
import type { AppDatabase, MaintenanceVendor } from '../../types';
import { computeMaintenanceKpis, getPeriodMaintenanceSlice } from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  EmptyPeriodState,
  UnifiedModal,
  UnifiedToolbar,
} from '../ui/UnifiedErpUi';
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

  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [specialty, setSpecialty] = useState('برودت و سردخانه');
  const [phone, setPhone] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');

  const filteredVendors = useMemo(() => {
    if (!search.trim()) return slice.vendors;
    return slice.vendors.filter((v) =>
      matchPersianString(`${v.name} ${v.specialty} ${v.contactPerson || ''} ${v.phone || ''}`, search)
    );
  }, [slice.vendors, search]);

  const handleSave = () => {
    if (isPeriodLocked || !name.trim()) {
      toast.warning('نام پیمانکار / شرکت الزامی است.');
      return;
    }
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
      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجوی نام پیمانکار، تخصص یا شماره تماس..."
        onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
        addLabel="ثبت پیمانکار جدید"
      />

      {filteredVendors.length === 0 ? (
        <EmptyPeriodState
          icon={Users}
          title="پیمانکاری در این دوره ثبت نشده است"
          description="تعمیرکاران و نمایندگی‌های بیرونی را ثبت کنید یا از عملیات ابتدای دوره منتقل نمایید."
          onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
          addLabel="ثبت پیمانکار جدید"
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredVendors.map((v) => {
            const stats = spendMap.get(v.id);
            return (
              <div key={v.id} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 text-xs shadow-xs">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="font-black text-slate-900 dark:text-slate-100">{v.name}</div>
                    <div className="text-[11px] text-rose-600 dark:text-rose-400 font-bold">{v.specialty}</div>
                  </div>
                  {!isPeriodLocked && (
                    <button type="button" onClick={() => handleDelete(v)} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {v.phone && (
                  <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 tabular-nums">
                    <Phone className="h-3.5 w-3.5" />
                    <span>{toPersianDigits(v.phone)}</span>
                    {v.contactPerson && <span className="text-slate-400">· {v.contactPerson}</span>}
                  </div>
                )}
                {v.address && <div className="text-[11px] text-slate-500">{v.address}</div>}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between tabular-nums text-[11px]">
                  <span className="text-slate-500">دستورات کار دوره: {toPersianDigits(stats?.workOrderCount || 0)}</span>
                  <span className="font-black text-slate-800 dark:text-slate-100">{formatWithCommas(stats?.totalCost || 0)} ریال</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <UnifiedModal
        open={showForm}
        onClose={() => setShowForm(false)}
        title="ثبت پیمانکار / تعمیرکار بیرونی"
        icon={Users}
        maxWidth="md"
        onSave={handleSave}
        saveLabel="ذخیره پیمانکار"
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold mb-1">نام پیمانکار / شرکت *</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div>
            <label className="block font-bold mb-1">تخصص</label>
            <input value={specialty} onChange={(e) => setSpecialty(e.target.value)} placeholder="برودت، برق، فر، اسپرسو، تأسیسات..." className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold mb-1">تلفن تماس</label>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
            <div>
              <label className="block font-bold mb-1">نام رابط</label>
              <input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">آدرس</label>
            <input value={address} onChange={(e) => setAddress(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
