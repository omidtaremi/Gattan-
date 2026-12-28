/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Edit3,
  ExternalLink,
  History,
  Plus,
  Printer,
  QrCode,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenanceAsset,
  MaintenanceAssetCategory,
  MaintenanceAssetStatus,
  MaintenanceCriticality,
} from '../../types';
import {
  ASSET_STATUS_LABELS,
  CRITICALITY_LABELS,
  WO_SOURCE_LABELS,
  WO_STATUS_LABELS,
  buildAssetQrPayload,
  buildAssetQrScanUrl,
  checkAssetWarranty,
  formatMinutesAsHoursFa,
  getPeriodMaintenanceSlice,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface AssetsViewProps {
  db: AppDatabase;
  periodId: string;
  isPeriodLocked: boolean;
  canManageQr: boolean;
  focusAssetCode?: string;
  onClearFocusAsset?: () => void;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
  onQuickReport?: (assetId: string) => void;
}

const EMPTY_FORM: Omit<MaintenanceAsset, 'id' | 'periodId' | 'createdAt'> = {
  assetCode: '',
  name: '',
  categoryId: '',
  departmentId: '',
  model: '',
  serialNumber: '',
  purchaseDate: '',
  warrantyEndDate: '',
  vendorId: '',
  vendorName: '',
  criticality: 'B',
  status: 'healthy',
  locationNote: '',
  imageUrl: '',
  manualUrl: '',
  notes: '',
  isActive: true,
};

export const AssetsView: React.FC<AssetsViewProps> = ({
  db,
  periodId,
  isPeriodLocked,
  canManageQr,
  focusAssetCode,
  onClearFocusAsset,
  onUpdateDatabase,
  onPrint,
  onQuickReport,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);

  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  // Categories inline manager
  const [showCatModal, setShowCatModal] = useState(false);
  const [newCatCode, setNewCatCode] = useState('');
  const [newCatName, setNewCatName] = useState('');

  // QR label modal & multi-label print sheet
  const [qrAsset, setQrAsset] = useState<MaintenanceAsset | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrSheetOpen, setQrSheetOpen] = useState(false);
  const [qrSheetImages, setQrSheetImages] = useState<Record<string, string>>({});

  // Asset history drawer
  const [historyAsset, setHistoryAsset] = useState<MaintenanceAsset | null>(null);

  useEffect(() => {
    if (!focusAssetCode) return;
    const match = slice.assets.find(
      (a) =>
        a.assetCode.toLowerCase() === focusAssetCode.toLowerCase() ||
        a.id.toLowerCase() === focusAssetCode.toLowerCase()
    );
    if (match) {
      setHistoryAsset(match);
    }
  }, [focusAssetCode, slice.assets]);

  useEffect(() => {
    if (!qrAsset) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    const url = buildAssetQrScanUrl(qrAsset);
    QRCode.toDataURL(url, { width: 280, margin: 1, errorCorrectionLevel: 'M' })
      .then((data) => {
        if (!cancelled) setQrDataUrl(data);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [qrAsset]);

  useEffect(() => {
    if (!qrSheetOpen) return;
    let cancelled = false;
    Promise.all(
      slice.assets.map(async (asset) => {
        try {
          const url = buildAssetQrScanUrl(asset);
          const data = await QRCode.toDataURL(url, { width: 180, margin: 1 });
          return [asset.id, data] as const;
        } catch {
          return [asset.id, ''] as const;
        }
      })
    ).then((pairs) => {
      if (cancelled) return;
      const map: Record<string, string> = {};
      for (const [id, data] of pairs) map[id] = data;
      setQrSheetImages(map);
    });
    return () => {
      cancelled = true;
    };
  }, [qrSheetOpen, slice.assets]);

  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';
  const catName = (id?: string) => slice.categories.find((c) => c.id === id)?.name || '—';

  const filteredAssets = useMemo(() => {
    return slice.assets.filter((a) => {
      if (deptFilter && a.departmentId !== deptFilter) return false;
      if (statusFilter && a.status !== statusFilter) return false;
      if (search.trim()) {
        const hay = `${a.assetCode} ${a.name} ${a.model || ''} ${a.serialNumber || ''} ${deptName(a.departmentId)}`;
        if (!matchPersianString(hay, search)) return false;
      }
      return true;
    });
  }, [slice.assets, deptFilter, statusFilter, search]);

  const handleOpenNew = () => {
    setEditingId(null);
    const nextNum = slice.assets.length + 1;
    setForm({
      ...EMPTY_FORM,
      assetCode: `EQ-${String(nextNum).padStart(3, '0')}`,
      purchaseDate: getTodayJalali(),
    });
    setShowForm(true);
  };

  const handleEdit = (asset: MaintenanceAsset) => {
    setEditingId(asset.id);
    setForm({
      assetCode: asset.assetCode,
      name: asset.name,
      categoryId: asset.categoryId || '',
      departmentId: asset.departmentId || '',
      model: asset.model || '',
      serialNumber: asset.serialNumber || '',
      purchaseDate: asset.purchaseDate || '',
      warrantyEndDate: asset.warrantyEndDate || '',
      vendorId: asset.vendorId || '',
      vendorName: asset.vendorName || '',
      criticality: asset.criticality,
      status: asset.status,
      locationNote: asset.locationNote || '',
      imageUrl: asset.imageUrl || '',
      manualUrl: asset.manualUrl || '',
      notes: asset.notes || '',
      isActive: asset.isActive !== false,
    });
    setShowForm(true);
  };

  const handleImageUpload = (file: File | null) => {
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setForm((prev) => ({ ...prev, imageUrl: String(reader.result || '') }));
    };
    reader.readAsDataURL(file);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked) {
      toast.error('دوره مالی قفل است و امکان ویرایش وجود ندارد.');
      return;
    }
    const code = form.assetCode.trim();
    const name = form.name.trim();
    if (!code || !name) {
      toast.warning('کد اموال و نام تجهیز الزامی است.');
      return;
    }
    const duplicateCode = slice.assets.find(
      (a) => a.id !== editingId && a.assetCode.trim().toLowerCase() === code.toLowerCase()
    );
    if (duplicateCode) {
      toast.warning(`کد اموال «${code}» قبلاً در این دوره برای «${duplicateCode.name}» ثبت شده است.`);
      return;
    }

    const vendorObj = slice.vendors.find((v) => v.id === form.vendorId);
    const allAssets = Array.isArray(db.maintenanceAssets) ? [...db.maintenanceAssets] : [];
    const nowIso = new Date().toISOString();

    if (editingId) {
      const idx = allAssets.findIndex((a) => a.id === editingId);
      if (idx >= 0) {
        allAssets[idx] = {
          ...allAssets[idx],
          ...form,
          assetCode: code,
          name,
          vendorName: vendorObj?.name || form.vendorName,
          qrPayload: buildAssetQrPayload({ id: editingId, assetCode: code, qrPayload: allAssets[idx].qrPayload }),
          updatedAt: nowIso,
        };
      }
      toast.success(`تجهیز «${name}» به‌روزرسانی شد.`);
    } else {
      const nextId = createSimpleIdGenerator(allAssets, 'ast')();
      allAssets.push({
        ...form,
        id: nextId,
        periodId,
        assetCode: code,
        name,
        vendorName: vendorObj?.name || form.vendorName,
        qrPayload: `gatan:asset:${code}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      toast.success(`تجهیز «${name}» ثبت شد.`);
    }

    onUpdateDatabase({ ...db, maintenanceAssets: allAssets });
    setShowForm(false);
    setEditingId(null);
  };

  const handleDelete = async (asset: MaintenanceAsset) => {
    if (isPeriodLocked) return;
    const confirmed = await toast.confirm({
      title: 'حذف تجهیز',
      message: `آیا از حذف «${asset.name}» (${asset.assetCode}) در این دوره اطمینان دارید؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!confirmed) return;
    const nextAssets = (db.maintenanceAssets || []).filter((a) => a.id !== asset.id);
    onUpdateDatabase({ ...db, maintenanceAssets: nextAssets });
    toast.success('تجهیز حذف شد.');
  };

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked || !newCatName.trim()) return;
    const allCats = Array.isArray(db.maintenanceAssetCategories) ? [...db.maintenanceAssetCategories] : [];
    const nextId = createSimpleIdGenerator(allCats, 'mcat')();
    const cat: MaintenanceAssetCategory = {
      id: nextId,
      periodId,
      code: newCatCode.trim() || `CAT-${slice.categories.length + 1}`,
      name: newCatName.trim(),
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    onUpdateDatabase({ ...db, maintenanceAssetCategories: [...allCats, cat] });
    setNewCatCode('');
    setNewCatName('');
    toast.success('دسته‌بندی اضافه شد.');
  };

  const handleDeleteCategory = (catId: string) => {
    if (isPeriodLocked) return;
    onUpdateDatabase({
      ...db,
      maintenanceAssetCategories: (db.maintenanceAssetCategories || []).filter((c) => c.id !== catId),
    });
  };

  const statusTone = (status: MaintenanceAssetStatus) => {
    if (status === 'healthy') return 'text-emerald-700 dark:text-emerald-400';
    if (status === 'needs_check') return 'text-amber-700 dark:text-amber-400';
    if (status === 'in_repair') return 'text-sky-700 dark:text-sky-400';
    return 'text-rose-700 dark:text-rose-400';
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجوی نام، کد اموال یا سریال..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-800 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>
          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-200"
          >
            <option value="">همه بخش‌ها</option>
            {slice.departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-200"
          >
            <option value="">همه وضعیت‌ها</option>
            {(Object.keys(ASSET_STATUS_LABELS) as MaintenanceAssetStatus[]).map((st) => (
              <option key={st} value={st}>{ASSET_STATUS_LABELS[st]}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCatModal(true)}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-200 cursor-pointer"
          >
            دسته‌بندی‌ها ({toPersianDigits(slice.categories.length)})
          </button>
          {canManageQr && slice.assets.length > 0 && (
            <button
              type="button"
              onClick={() => setQrSheetOpen(true)}
              className="px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-slate-50 dark:hover:bg-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer"
            >
              <QrCode className="h-3.5 w-3.5 text-emerald-600" />
              <span>چاپ برگه QR</span>
            </button>
          )}
          <button
            type="button"
            disabled={isPeriodLocked}
            onClick={handleOpenNew}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>ثبت تجهیز جدید</span>
          </button>
        </div>
      </div>

      {/* Assets Table */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 text-slate-600 dark:text-zinc-400">
                <th className="py-3 px-3 font-bold">کد اموال</th>
                <th className="py-3 px-3 font-bold">نام تجهیز / مدل</th>
                <th className="py-3 px-3 font-bold">بخش / دسته</th>
                <th className="py-3 px-3 font-bold">بحرانیت</th>
                <th className="py-3 px-3 font-bold">وضعیت</th>
                <th className="py-3 px-3 font-bold">گارانتی</th>
                <th className="py-3 px-3 font-bold text-left">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {filteredAssets.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-zinc-400">
                    هیچ تجهیزی در این دوره ثبت نشده است. برای شروع روی «ثبت تجهیز جدید» کلیک کنید یا از عملیات ابتدای دوره منتقل نمایید.
                  </td>
                </tr>
              ) : (
                filteredAssets.map((asset) => {
                  const warranty = checkAssetWarranty(asset);
                  return (
                    <tr key={asset.id} className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40 transition-colors">
                      <td className="py-3 px-3 font-black text-slate-800 dark:text-zinc-100 tabular-nums whitespace-nowrap">
                        {toPersianDigits(asset.assetCode)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5">
                          {asset.imageUrl ? (
                            <img
                              src={asset.imageUrl}
                              alt={asset.name}
                              className="h-9 w-9 rounded-lg object-cover border border-slate-200 dark:border-zinc-700 shrink-0"
                            />
                          ) : null}
                          <div>
                            <div className="font-bold text-slate-900 dark:text-zinc-100">{asset.name}</div>
                            <div className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
                              {[asset.model, asset.serialNumber && `سریال: ${asset.serialNumber}`].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-zinc-300">
                        <div>{deptName(asset.departmentId)}</div>
                        <div className="text-[11px] text-slate-400 dark:text-zinc-500">{catName(asset.categoryId)}</div>
                      </td>
                      <td className="py-3 px-3 font-bold tabular-nums">
                        <span className={asset.criticality === 'A' ? 'text-rose-600 dark:text-rose-400' : asset.criticality === 'B' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-zinc-400'}>
                          {CRITICALITY_LABELS[asset.criticality]}
                        </span>
                      </td>
                      <td className={`py-3 px-3 font-bold ${statusTone(asset.status)}`}>
                        {ASSET_STATUS_LABELS[asset.status]}
                      </td>
                      <td className="py-3 px-3 tabular-nums text-[11px]">
                        {warranty.isActive ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                            معتبر تا {toPersianDigits(warranty.warrantyEndDate || '')}
                          </span>
                        ) : warranty.hasWarranty ? (
                          <span className="text-slate-400 dark:text-zinc-500">
                            منقضی ({toPersianDigits(warranty.warrantyEndDate || '')})
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-zinc-600">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center justify-end gap-1">
                          {canManageQr && (
                            <button
                              type="button"
                              onClick={() => setQrAsset(asset)}
                              title="برچسب QR"
                              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                            >
                              <QrCode className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setHistoryAsset(asset)}
                            title="سابقه و کارت فنی"
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                          >
                            <History className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onPrint({ type: 'asset_history', asset })}
                            title="چاپ کارت سابقه"
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                          >
                            <Printer className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            disabled={isPeriodLocked}
                            onClick={() => handleEdit(asset)}
                            title="ویرایش"
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-sky-600 dark:text-sky-400 disabled:opacity-40 cursor-pointer"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            disabled={isPeriodLocked}
                            onClick={() => handleDelete(asset)}
                            title="حذف"
                            className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 disabled:opacity-40 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Edit Asset Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSave}
            className="w-full max-w-2xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden my-auto"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black text-slate-900 dark:text-zinc-100">
                {editingId ? 'ویرایش شناسنامه تجهیز' : 'ثبت تجهیز / دستگاه جدید'}
              </h3>
              <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-h-[75vh] overflow-y-auto text-xs">
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">کد یکتای اموال *</label>
                <input
                  required
                  value={form.assetCode}
                  onChange={(e) => setForm({ ...form, assetCode: e.target.value })}
                  placeholder="مثلاً EQ-001"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">نام تجهیز / دستگاه *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="مثلاً فر دوار ۱۶ دیس کارگاه"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">دسته‌بندی</label>
                <select
                  value={form.categoryId}
                  onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  <option value="">انتخاب کنید...</option>
                  {slice.categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">بخش / دپارتمان</label>
                <select
                  value={form.departmentId}
                  onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  <option value="">انتخاب کنید...</option>
                  {slice.departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">مدل</label>
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">شماره سریال</label>
                <input
                  value={form.serialNumber}
                  onChange={(e) => setForm({ ...form, serialNumber: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">تاریخ خرید (شمسی)</label>
                <input
                  value={form.purchaseDate}
                  onChange={(e) => setForm({ ...form, purchaseDate: e.target.value })}
                  placeholder="1404/01/15"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">تاریخ پایان گارانتی (شمسی)</label>
                <input
                  value={form.warrantyEndDate}
                  onChange={(e) => setForm({ ...form, warrantyEndDate: e.target.value })}
                  placeholder="1406/01/15"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">درجه بحرانی</label>
                <select
                  value={form.criticality}
                  onChange={(e) => setForm({ ...form, criticality: e.target.value as MaintenanceCriticality })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  <option value="A">A — بحرانی</option>
                  <option value="B">B — مهم</option>
                  <option value="C">C — عادی</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">وضعیت فعلی</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as MaintenanceAssetStatus })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  {(Object.keys(ASSET_STATUS_LABELS) as MaintenanceAssetStatus[]).map((st) => (
                    <option key={st} value={st}>{ASSET_STATUS_LABELS[st]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">تأمین‌کننده / نمایندگی</label>
                <select
                  value={form.vendorId}
                  onChange={(e) => setForm({ ...form, vendorId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  <option value="">انتخاب پیمانکار/نمایندگی...</option>
                  {slice.vendors.map((v) => (
                    <option key={v.id} value={v.id}>{v.name} ({v.specialty})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">لینک دفترچه راهنما</label>
                <input
                  value={form.manualUrl}
                  onChange={(e) => setForm({ ...form, manualUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 ltr text-left"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">تصویر تجهیز</label>
                <div className="flex items-center gap-3">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => handleImageUpload(e.target.files?.[0] || null)}
                    className="text-[11px]"
                  />
                  {form.imageUrl && (
                    <img src={form.imageUrl} alt="preview" className="h-12 w-12 rounded-lg object-cover border border-slate-300" />
                  )}
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">توضیحات فنی / موقعیت نصب</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/40">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
              >
                ذخیره تجهیز
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Categories Modal */}
      {showCatModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">دسته‌بندی تجهیزات (دوره جاری)</h3>
              <button type="button" onClick={() => setShowCatModal(false)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              {!isPeriodLocked && (
                <form onSubmit={handleAddCategory} className="flex gap-2">
                  <input
                    value={newCatCode}
                    onChange={(e) => setNewCatCode(e.target.value)}
                    placeholder="کد"
                    className="w-20 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                  <input
                    required
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    placeholder="نام دسته‌بندی (مثلاً فر و تنور، برودت، کافه...)"
                    className="flex-1 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                  <button type="submit" className="px-3 py-2 rounded-lg bg-emerald-600 text-white font-bold cursor-pointer">
                    افزودن
                  </button>
                </form>
              )}
              <div className="divide-y divide-slate-100 dark:divide-zinc-800 max-h-60 overflow-y-auto">
                {slice.categories.length === 0 ? (
                  <p className="py-4 text-center text-slate-500">دسته‌بندی ثبت نشده است.</p>
                ) : slice.categories.map((c) => (
                  <div key={c.id} className="flex items-center justify-between py-2">
                    <div>
                      <span className="font-bold">{c.name}</span>
                      <span className="text-slate-400 mr-2 tabular-nums text-[11px]">{c.code}</span>
                    </div>
                    {!isPeriodLocked && (
                      <button type="button" onClick={() => handleDeleteCategory(c.id)} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Single QR Code Label Modal */}
      {qrAsset && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 print:bg-white print:p-0">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl p-5 text-center space-y-4">
            <div className="flex items-center justify-between print:hidden">
              <h3 className="text-sm font-black">برچسب QR تجهیز</h3>
              <button type="button" onClick={() => setQrAsset(null)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="border-2 border-dashed border-slate-300 dark:border-zinc-700 rounded-xl p-4 bg-white text-slate-900 space-y-2">
              <div className="text-[11px] font-black text-slate-500">مجموعه گاتان · نت (CMMS)</div>
              {qrDataUrl && <img src={qrDataUrl} alt="QR Code" className="mx-auto w-44 h-44" />}
              <div className="text-sm font-black">{qrAsset.name}</div>
              <div className="text-xs font-bold tabular-nums">{toPersianDigits(qrAsset.assetCode)} · {deptName(qrAsset.departmentId)}</div>
              <div className="text-[10px] text-slate-500">برای گزارش خرابی و مشاهده سابقه اسکن کنید</div>
            </div>
            <div className="flex gap-2 justify-center print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="h-4 w-4" />
                <span>چاپ برچسب</span>
              </button>
              {onQuickReport && !isPeriodLocked && (
                <button
                  type="button"
                  onClick={() => {
                    const id = qrAsset.id;
                    setQrAsset(null);
                    onQuickReport(id);
                  }}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer"
                >
                  ثبت خرابی سریع
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Batch Printable QR Sheet */}
      {qrSheetOpen && (
        <div className="fixed inset-0 z-[100] bg-slate-900/70 backdrop-blur-sm overflow-y-auto p-4 print:static print:bg-white print:p-0">
          <div className="max-w-[210mm] mx-auto mb-3 flex items-center justify-between bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl px-4 py-2.5 print:hidden">
            <span className="text-sm font-black">چاپ دسته‌ای برچسب QR تجهیزات ({toPersianDigits(slice.assets.length)})</span>
            <div className="flex gap-2">
              <button type="button" onClick={() => window.print()} className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 cursor-pointer">
                <Printer className="h-4 w-4" /><span>چاپ A4</span>
              </button>
              <button type="button" onClick={() => setQrSheetOpen(false)} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer">بستن</button>
            </div>
          </div>
          <div className="max-w-[210mm] mx-auto bg-white text-slate-900 p-6 rounded-lg grid grid-cols-3 gap-4 print:shadow-none print:p-2">
            {slice.assets.map((asset) => (
              <div key={asset.id} className="border border-slate-400 rounded-lg p-3 text-center space-y-1 break-inside-avoid">
                <div className="text-[10px] font-bold text-slate-500">گاتان · نت</div>
                {qrSheetImages[asset.id] && <img src={qrSheetImages[asset.id]} alt={asset.assetCode} className="w-28 h-28 mx-auto" />}
                <div className="text-xs font-black truncate">{asset.name}</div>
                <div className="text-[10.5px] font-bold tabular-nums">{toPersianDigits(asset.assetCode)} · {deptName(asset.departmentId)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Asset History Drawer */}
      {historyAsset && (() => {
        const warranty = checkAssetWarranty(historyAsset);
        const wos = slice.workOrders.filter((w) => w.assetId === historyAsset.id && w.status !== 'cancelled');
        const totalCost = wos.reduce((s, w) => s + Number(w.totalCost || 0), 0);
        const totalDowntime = wos.reduce((s, w) => s + Number(w.downtimeMinutes || 0), 0);
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex justify-end">
            <div className="w-full max-w-lg bg-white dark:bg-zinc-900 h-full shadow-2xl border-r border-slate-200 dark:border-zinc-800 flex flex-col">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-zinc-100">{historyAsset.name}</h3>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    کد اموال: {toPersianDigits(historyAsset.assetCode)} · {deptName(historyAsset.departmentId)} · {ASSET_STATUS_LABELS[historyAsset.status]}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setHistoryAsset(null);
                    onClearFocusAsset?.();
                  }}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
                {warranty.isActive && (
                  <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>تجهیز دارای گارانتی معتبر است (تا {toPersianDigits(warranty.warrantyEndDate || '')} · {toPersianDigits(warranty.remainingDays)} روز باقی‌مانده).</span>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center border border-slate-200 dark:border-zinc-800 rounded-xl p-3 tabular-nums">
                  <div>
                    <div className="text-[10px] text-slate-500">تعداد کار</div>
                    <div className="text-sm font-black">{toPersianDigits(wos.length)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">زمان توقف</div>
                    <div className="text-sm font-black">{toPersianDigits(formatMinutesAsHoursFa(totalDowntime))}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">هزینه کل دوره</div>
                    <div className="text-sm font-black">{formatWithCommas(totalCost)}</div>
                  </div>
                </div>

                {historyAsset.manualUrl && (
                  <a
                    href={historyAsset.manualUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>باز کردن دفترچه راهنما</span>
                  </a>
                )}

                <div className="space-y-2">
                  <div className="font-black text-slate-700 dark:text-zinc-200">سوابق خرابی و تعمیرات در این دوره</div>
                  {wos.length === 0 ? (
                    <p className="text-slate-500 py-4 text-center">سابقه‌ای در این دوره ثبت نشده است.</p>
                  ) : wos.map((w) => (
                    <div key={w.id} className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 space-y-1">
                      <div className="flex items-center justify-between font-bold">
                        <span>{w.title}</span>
                        <span className="text-[11px] text-slate-500">{WO_STATUS_LABELS[w.status]}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {WO_SOURCE_LABELS[w.source]} · توقف: {toPersianDigits(w.downtimeMinutes || 0)} د · هزینه: {formatWithCommas(w.totalCost)} ریال
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="p-4 border-t border-slate-200 dark:border-zinc-800 flex items-center gap-2">
                {onQuickReport && !isPeriodLocked && (
                  <button
                    type="button"
                    onClick={() => {
                      const id = historyAsset.id;
                      setHistoryAsset(null);
                      onQuickReport(id);
                    }}
                    className="flex-1 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer"
                  >
                    ثبت سریع خرابی
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onPrint({ type: 'asset_history', asset: historyAsset })}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="h-4 w-4" />
                  <span>چاپ کارت</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
