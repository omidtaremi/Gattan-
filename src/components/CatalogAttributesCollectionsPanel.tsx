/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Coffee,
  Eye,
  EyeOff,
  HeartPulse,
  Layers,
  Plus,
  Search,
  ShoppingBag,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  CatalogCollection,
  DigitalMenuCategory,
  DigitalMenuConfig,
  DigitalMenuProductSetting,
  getCategoryFullLabelFa,
  getMainCategories,
  isAttributeEnabledForChannel,
  isCollectionEnabledForChannel,
  ProductAttributeDefinition,
  ProductAttributeKind,
  SUGGESTED_HEALTH_ATTRIBUTES,
} from '../shared/digitalMenu';
import { Product } from '../types';
import { toPersianDigits } from '../utils/persianUtils';
import { nextSimpleId } from '../utils/simpleId';

interface CatalogAttributesCollectionsPanelProps {
  config: DigitalMenuConfig;
  menuCategories: DigitalMenuCategory[];
  menuProductEntries: Array<{ product: Product; setting: DigitalMenuProductSetting }>;
  onUpdateConfig: (updater: (prev: DigitalMenuConfig) => DigitalMenuConfig) => void;
  onShowToast: (type: 'success' | 'error', text: string) => void;
}

export const CatalogAttributesCollectionsPanel: React.FC<
  CatalogAttributesCollectionsPanelProps
> = ({ config, menuCategories, menuProductEntries, onUpdateConfig, onShowToast }) => {
  const [activeSection, setActiveSection] = useState<'attributes' | 'collections'>('attributes');

  // Attribute form states
  const [newAttrLabelFa, setNewAttrLabelFa] = useState('');
  const [newAttrLabelEn, setNewAttrLabelEn] = useState('');
  const [newAttrDescFa, setNewAttrDescFa] = useState('');
  const [newAttrKind, setNewAttrKind] = useState<ProductAttributeKind>('health');

  // Collection form states
  const [newColTitleFa, setNewColTitleFa] = useState('');
  const [newColTitleEn, setNewColTitleEn] = useState('');
  const [newColDescFa, setNewColDescFa] = useState('');
  const [expandedCollectionId, setExpandedCollectionId] = useState<string | null>(null);
  const [colProductSearch, setColProductSearch] = useState('');
  const [colProductCatFilter, setColProductCatFilter] = useState('all');

  const attributes = useMemo(
    () => [...(config.attributes || [])].sort((a, b) => a.displayOrder - b.displayOrder),
    [config.attributes]
  );

  const collections = useMemo(
    () => [...(config.collections || [])].sort((a, b) => a.displayOrder - b.displayOrder),
    [config.collections]
  );

  const mainCategories = useMemo(() => getMainCategories(menuCategories), [menuCategories]);

  const productCountByAttribute = useMemo(() => {
    const map = new Map<string, number>();
    for (const { setting } of menuProductEntries) {
      for (const id of setting.dietaryLabels || []) {
        map.set(id, (map.get(id) || 0) + 1);
      }
    }
    return map;
  }, [menuProductEntries]);

  const validMenuProductIdSet = useMemo(
    () => new Set(menuProductEntries.map((e) => e.product.id)),
    [menuProductEntries]
  );

  // Quick-add health attribute presets not already in config.attributes
  const availableHealthPresets = useMemo(() => {
    const existingIds = new Set(attributes.map((a) => a.id));
    const existingLabels = new Set(attributes.map((a) => a.labelFa.trim()));
    return SUGGESTED_HEALTH_ATTRIBUTES.filter(
      (preset) => !existingIds.has(preset.id) && !existingLabels.has(preset.labelFa.trim())
    );
  }, [attributes]);

  // ---------------------------------------------------------------------------
  // Attribute CRUD
  // ---------------------------------------------------------------------------
  const handleAddAttribute = (e: React.FormEvent) => {
    e.preventDefault();
    const labelFa = newAttrLabelFa.trim();
    if (!labelFa) {
      onShowToast('error', 'لطفاً عنوان فارسی ویژگی را وارد نمایید.');
      return;
    }
    const maxOrder = attributes.reduce((m, a) => Math.max(m, a.displayOrder), 0);
    const nextAttr: ProductAttributeDefinition = {
      id: nextSimpleId(attributes, 'attr'),
      labelFa,
      labelEn: newAttrLabelEn.trim(),
      descriptionFa: newAttrDescFa.trim(),
      descriptionEn: '',
      kind: newAttrKind,
      isActive: true,
      showInCafeMenu: true,
      showInOnlineStore: true,
      displayOrder: maxOrder + 10,
    };
    onUpdateConfig((prev) => ({
      ...prev,
      attributes: [...(prev.attributes || []), nextAttr],
    }));
    setNewAttrLabelFa('');
    setNewAttrLabelEn('');
    setNewAttrDescFa('');
    onShowToast('success', `ویژگی «${labelFa}» به کاتالوگ اضافه شد.`);
  };

  const handleQuickAddHealthPreset = (
    preset: (typeof SUGGESTED_HEALTH_ATTRIBUTES)[number]
  ) => {
    const maxOrder = attributes.reduce((m, a) => Math.max(m, a.displayOrder), 0);
    const nextAttr: ProductAttributeDefinition = {
      id: attributes.some((a) => a.id === preset.id)
        ? nextSimpleId(attributes, 'attr')
        : preset.id,
      labelFa: preset.labelFa,
      labelEn: preset.labelEn,
      descriptionFa: '',
      descriptionEn: '',
      kind: preset.kind,
      isActive: true,
      showInCafeMenu: true,
      showInOnlineStore: true,
      displayOrder: maxOrder + 10,
    };
    onUpdateConfig((prev) => ({
      ...prev,
      attributes: [...(prev.attributes || []), nextAttr],
    }));
    onShowToast(
      'success',
      `ویژگی سلامت‌محور «${preset.labelFa}» اضافه شد. اکنون می‌توانید در بخش محصولات، آن را به کالاهای دلخواه متصل کنید.`
    );
  };

  const patchAttribute = (attrId: string, patch: Partial<ProductAttributeDefinition>) => {
    onUpdateConfig((prev) => ({
      ...prev,
      attributes: (prev.attributes || []).map((a) =>
        a.id === attrId ? { ...a, ...patch } : a
      ),
    }));
  };

  const moveAttribute = (idx: number, direction: -1 | 1) => {
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= attributes.length) return;
    const reordered = [...attributes];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);
    const normalized = reordered.map((a, i) => ({ ...a, displayOrder: (i + 1) * 10 }));
    onUpdateConfig((prev) => ({ ...prev, attributes: normalized }));
  };

  const deleteAttribute = (attr: ProductAttributeDefinition) => {
    onUpdateConfig((prev) => {
      const nextProducts: Record<string, DigitalMenuProductSetting> = {};
      for (const [pid, setting] of Object.entries(prev.products) as Array<
        [string, DigitalMenuProductSetting]
      >) {
        const labels = setting.dietaryLabels || [];
        nextProducts[pid] = labels.includes(attr.id)
          ? { ...setting, dietaryLabels: labels.filter((id) => id !== attr.id) }
          : setting;
      }
      return {
        ...prev,
        attributes: (prev.attributes || []).filter((a) => a.id !== attr.id),
        products: nextProducts,
      };
    });
    onShowToast('success', `ویژگی «${attr.labelFa}» حذف شد (هیچ محصولی حذف نشد).`);
  };

  // ---------------------------------------------------------------------------
  // Collection CRUD
  // ---------------------------------------------------------------------------
  const handleAddCollection = (e: React.FormEvent) => {
    e.preventDefault();
    const titleFa = newColTitleFa.trim();
    if (!titleFa) {
      onShowToast('error', 'لطفاً عنوان فارسی مجموعه پیشنهادی را وارد نمایید.');
      return;
    }
    const maxOrder = collections.reduce((m, c) => Math.max(m, c.displayOrder), 0);
    const newCol: CatalogCollection = {
      id: nextSimpleId(collections, 'col'),
      titleFa,
      titleEn: newColTitleEn.trim(),
      descriptionFa: newColDescFa.trim(),
      descriptionEn: '',
      productIds: [],
      isActive: true,
      showInCafeMenu: true,
      showInOnlineStore: true,
      displayOrder: maxOrder + 10,
    };
    onUpdateConfig((prev) => ({
      ...prev,
      collections: [...(prev.collections || []), newCol],
    }));
    setNewColTitleFa('');
    setNewColTitleEn('');
    setNewColDescFa('');
    setExpandedCollectionId(newCol.id);
    onShowToast('success', `مجموعه پیشنهادی «${titleFa}» ساخته شد. اکنون محصولات آن را انتخاب کنید.`);
  };

  const patchCollection = (colId: string, patch: Partial<CatalogCollection>) => {
    onUpdateConfig((prev) => ({
      ...prev,
      collections: (prev.collections || []).map((c) =>
        c.id === colId ? { ...c, ...patch } : c
      ),
    }));
  };

  const moveCollection = (idx: number, direction: -1 | 1) => {
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= collections.length) return;
    const reordered = [...collections];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);
    const normalized = reordered.map((c, i) => ({ ...c, displayOrder: (i + 1) * 10 }));
    onUpdateConfig((prev) => ({ ...prev, collections: normalized }));
  };

  const deleteCollection = (col: CatalogCollection) => {
    onUpdateConfig((prev) => ({
      ...prev,
      collections: (prev.collections || []).filter((c) => c.id !== col.id),
    }));
    if (expandedCollectionId === col.id) setExpandedCollectionId(null);
    onShowToast('success', `مجموعه «${col.titleFa}» حذف شد (دسته‌بندی و محصولات دست‌نخورده باقی ماندند).`);
  };

  const toggleProductInCollection = (colId: string, productId: string) => {
    onUpdateConfig((prev) => ({
      ...prev,
      collections: (prev.collections || []).map((c) => {
        if (c.id !== colId) return c;
        const exists = c.productIds.includes(productId);
        return {
          ...c,
          productIds: exists
            ? c.productIds.filter((id) => id !== productId)
            : [...c.productIds, productId],
        };
      }),
    }));
  };

  const pickerProducts = useMemo(() => {
    const q = colProductSearch.trim().toLowerCase();
    return menuProductEntries.filter(({ product, setting }) => {
      if (colProductCatFilter !== 'all' && setting.menuCategoryId !== colProductCatFilter) {
        return false;
      }
      if (!q) return true;
      return (
        product.name.toLowerCase().includes(q) ||
        (setting.nameFaOverride || '').toLowerCase().includes(q) ||
        String(product.code || '').toLowerCase().includes(q)
      );
    });
  }, [menuProductEntries, colProductSearch, colProductCatFilter]);

  return (
    <div id="digital-menu-admin-printable" className="space-y-4">
      {/* Section Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveSection('attributes')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-black transition-all cursor-pointer ${
            activeSection === 'attributes'
              ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
              : 'bg-white dark:bg-[#11131a] border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:border-emerald-400'
          }`}
        >
          <HeartPulse className="h-4 w-4" />
          <span>ویژگی‌های محصول و فیلترهای سلامت‌محور</span>
          <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/15 font-mono">
            {toPersianDigits(attributes.length)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSection('collections')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-black transition-all cursor-pointer ${
            activeSection === 'collections'
              ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
              : 'bg-white dark:bg-[#11131a] border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:border-amber-400'
          }`}
        >
          <Sparkles className="h-4 w-4" />
          <span>مجموعه‌های پیشنهادی و موقعیت مصرف</span>
          <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/15 font-mono">
            {toPersianDigits(collections.length)}
          </span>
        </button>
      </div>

      {/* ================================================================= */}
      {/* SECTION 1: PRODUCT ATTRIBUTES & HEALTH FILTERS                     */}
      {/* ================================================================= */}
      {activeSection === 'attributes' && (
        <div className="space-y-4">
          <form
            onSubmit={handleAddAttribute}
            className="bg-white dark:bg-[#11131a] border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 space-y-3"
          >
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                <Tag className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <span>تعریف ویژگی محصول یا فیلتر سلامت‌محور جدید</span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
                ویژگی‌ها کاملاً مستقل از دسته‌بندی اصلی هستند. هر محصول دقیقاً یک دسته اصلی دارد اما می‌تواند چند ویژگی (مثل کم‌شکر، سبوس‌دار یا بدون گلوتن) بگیرد. در نمای عمومی فقط ویژگی‌های فعالِ متصل به حداقل یک محصول نمایش داده می‌شوند.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                type="text"
                value={newAttrLabelFa}
                onChange={(e) => setNewAttrLabelFa(e.target.value)}
                placeholder="عنوان فارسی ویژگی * (مثلاً: سبوس‌دار)"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
              />
              <input
                type="text"
                dir="ltr"
                value={newAttrLabelEn}
                onChange={(e) => setNewAttrLabelEn(e.target.value)}
                placeholder="English Label (e.g., Whole Grain)"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
              />
              <select
                value={newAttrKind}
                onChange={(e) => setNewAttrKind(e.target.value as ProductAttributeKind)}
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
              >
                <option value="health">ویژگی سلامت‌محور (Health Filter)</option>
                <option value="feature">ویژگی معرفی / عمومی</option>
              </select>
              <input
                type="text"
                value={newAttrDescFa}
                onChange={(e) => setNewAttrDescFa(e.target.value)}
                placeholder="توضیح اختیاری نمایشی در جزئیات محصول"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Plus className="h-4 w-4" />
                <span>افزودن ویژگی</span>
              </button>
            </div>

            {availableHealthPresets.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 space-y-2">
                <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400">
                  افزودن سریع ویژگی‌های پیشنهادی سلامت‌محور (فقط تعریف ویژگی اضافه می‌شود و به هیچ محصولی خودکار تخصیص نمی‌یابد):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {availableHealthPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleQuickAddHealthPreset(preset)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer transition-colors"
                    >
                      <Plus className="h-3 w-3" />
                      <span>{preset.labelFa}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>

          {attributes.length === 0 ? (
            <div className="bg-white dark:bg-[#11131a] border border-slate-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
              هنوز هیچ ویژگی محصولی تعریف نشده است. از فرم بالا ویژگی‌های موردنظر خود را اضافه کنید.
            </div>
          ) : (
            <div className="space-y-2.5">
              {attributes.map((attr, idx) => {
                const count = productCountByAttribute.get(attr.id) || 0;
                const inCafe = isAttributeEnabledForChannel(attr, 'cafe');
                const inOnline = isAttributeEnabledForChannel(attr, 'online');

                return (
                  <div
                    key={attr.id}
                    className={`bg-white dark:bg-[#11131a] border rounded-2xl p-4 space-y-3 transition-opacity ${
                      attr.isActive
                        ? 'border-slate-200 dark:border-zinc-800'
                        : 'border-slate-200/60 dark:border-zinc-800/50 opacity-65'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex flex-col gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveAttribute(idx, -1)}
                            className="p-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
                            title="انتقال به بالا"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === attributes.length - 1}
                            onClick={() => moveAttribute(idx, 1)}
                            className="p-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
                            title="انتقال به پایین"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>

                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-black text-slate-900 dark:text-white">
                              {attr.labelFa}
                            </span>
                            {attr.labelEn && (
                              <span dir="ltr" className="text-xs text-slate-500 dark:text-zinc-400">
                                ({attr.labelEn})
                              </span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                attr.kind === 'health'
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/50'
                                  : 'bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-700/50'
                              }`}
                            >
                              {attr.kind === 'health' ? 'سلامت‌محور' : 'ویژگی عمومی'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                            متصل به {toPersianDigits(count)} محصول در کاتالوگ
                            {count === 0 && ' · تا زمان اتصال به حداقل یک محصول، در فروشگاه نمایش داده نمی‌شود'}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => patchAttribute(attr.id, { isActive: !attr.isActive })}
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                            attr.isActive
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          {attr.isActive ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                          <span>{attr.isActive ? 'فعال' : 'غیرفعال'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={!attr.isActive}
                          onClick={() =>
                            patchAttribute(attr.id, { showInCafeMenu: !inCafe })
                          }
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                            inCafe
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          <Coffee className="h-3.5 w-3.5" />
                          <span>منوی کافه</span>
                        </button>

                        <button
                          type="button"
                          disabled={!attr.isActive}
                          onClick={() =>
                            patchAttribute(attr.id, { showInOnlineStore: !inOnline })
                          }
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                            inOnline
                              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/50 text-amber-700 dark:text-amber-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          <ShoppingBag className="h-3.5 w-3.5" />
                          <span>فروشگاه آنلاین</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => deleteAttribute(attr)}
                          title="حذف ویژگی"
                          className="p-2 rounded-xl border border-rose-200 dark:border-rose-800/50 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800">
                      <input
                        type="text"
                        value={attr.labelFa}
                        onChange={(e) => patchAttribute(attr.id, { labelFa: e.target.value })}
                        placeholder="عنوان فارسی"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={attr.labelEn}
                        onChange={(e) => patchAttribute(attr.id, { labelEn: e.target.value })}
                        placeholder="English Label"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                      />
                      <select
                        value={attr.kind}
                        onChange={(e) =>
                          patchAttribute(attr.id, { kind: e.target.value as ProductAttributeKind })
                        }
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      >
                        <option value="health">سلامت‌محور</option>
                        <option value="feature">عمومی / معرفی</option>
                      </select>
                      <input
                        type="text"
                        value={attr.descriptionFa || ''}
                        onChange={(e) =>
                          patchAttribute(attr.id, { descriptionFa: e.target.value })
                        }
                        placeholder="توضیح کوتاه فارسی (اختیاری)"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SECTION 2: CURATED COLLECTIONS / CONSUMPTION OCCASIONS             */}
      {/* ================================================================= */}
      {activeSection === 'collections' && (
        <div className="space-y-4">
          <form
            onSubmit={handleAddCollection}
            className="bg-white dark:bg-[#11131a] border border-slate-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 space-y-3"
          >
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                <Layers className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <span>ایجاد مجموعه پیشنهادی یا موقعیت مصرف جدید</span>
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
                مجموعه‌های پیشنهادی (مانند «پیشنهادهای گاتان»، «صبحانه»، «پذیرایی مهمانی» یا «میان‌وعده سالم») محصولاتِ چند دسته‌بندی مختلف را کنار هم نمایش می‌دهند بدون آنکه دسته‌بندی اصلی یا زیر‌دسته محصول تغییر کند.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                value={newColTitleFa}
                onChange={(e) => setNewColTitleFa(e.target.value)}
                placeholder="عنوان فارسی مجموعه * (مثلاً: پذیرایی مهمانی)"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
              />
              <input
                type="text"
                dir="ltr"
                value={newColTitleEn}
                onChange={(e) => setNewColTitleEn(e.target.value)}
                placeholder="English Title (e.g., Party & Hosting)"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
              />
              <input
                type="text"
                value={newColDescFa}
                onChange={(e) => setNewColDescFa(e.target.value)}
                placeholder="توضیح کوتاه فارسی (اختیاری)"
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              >
                <Plus className="h-4 w-4" />
                <span>ساخت مجموعه پیشنهادی</span>
              </button>
            </div>
          </form>

          {collections.length === 0 ? (
            <div className="bg-white dark:bg-[#11131a] border border-dashed border-slate-300 dark:border-zinc-700 rounded-2xl p-8 text-center space-y-2">
              <p className="text-xs font-bold text-slate-600 dark:text-zinc-300">
                هنوز مجموعه پیشنهادی تعریف نشده است.
              </p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                در صورت نیاز می‌توانید از فرم بالا مجموعه‌هایی مثل «پیشنهادهای گاتان»، «صبحانه» یا «پذیرایی مهمانی» بسازید و محصولات مرتبط را از دسته‌های مختلف انتخاب کنید.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {collections.map((col, idx) => {
                const activeMemberCount = col.productIds.filter((pid) =>
                  validMenuProductIdSet.has(pid)
                ).length;
                const inCafe = isCollectionEnabledForChannel(col, 'cafe');
                const inOnline = isCollectionEnabledForChannel(col, 'online');
                const isExpanded = expandedCollectionId === col.id;

                return (
                  <div
                    key={col.id}
                    className={`bg-white dark:bg-[#11131a] border rounded-2xl p-4 space-y-3 transition-opacity ${
                      col.isActive
                        ? 'border-slate-200 dark:border-zinc-800'
                        : 'border-slate-200/60 dark:border-zinc-800/50 opacity-65'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex flex-col gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveCollection(idx, -1)}
                            className="p-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === collections.length - 1}
                            onClick={() => moveCollection(idx, 1)}
                            className="p-1 rounded border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>

                        <div>
                          <div className="text-sm font-black text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
                            <span>{col.titleFa}</span>
                            {col.titleEn && (
                              <span dir="ltr" className="text-xs font-normal text-slate-500">
                                ({col.titleEn})
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                            {toPersianDigits(activeMemberCount)} محصول عضو این مجموعه
                            {activeMemberCount === 0 && ' · مجموعه‌های خالی در نمای عمومی نمایش داده نمی‌شوند'}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCollectionId(isExpanded ? null : col.id)
                          }
                          className="px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <span>انتخاب محصولات ({toPersianDigits(activeMemberCount)})</span>
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => patchCollection(col.id, { isActive: !col.isActive })}
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer ${
                            col.isActive
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          {col.isActive ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                          <span>{col.isActive ? 'فعال' : 'غیرفعال'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={!col.isActive}
                          onClick={() => patchCollection(col.id, { showInCafeMenu: !inCafe })}
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                            inCafe
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          <Coffee className="h-3.5 w-3.5" />
                          <span>منوی کافه</span>
                        </button>

                        <button
                          type="button"
                          disabled={!col.isActive}
                          onClick={() =>
                            patchCollection(col.id, { showInOnlineStore: !inOnline })
                          }
                          className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                            inOnline
                              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700/50 text-amber-700 dark:text-amber-300'
                              : 'bg-slate-100 dark:bg-zinc-900 border-slate-300 dark:border-zinc-700 text-slate-500'
                          }`}
                        >
                          <ShoppingBag className="h-3.5 w-3.5" />
                          <span>فروشگاه آنلاین</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => deleteCollection(col)}
                          title="حذف مجموعه"
                          className="p-2 rounded-xl border border-rose-200 dark:border-rose-800/50 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100 dark:border-zinc-800">
                      <input
                        type="text"
                        value={col.titleFa}
                        onChange={(e) => patchCollection(col.id, { titleFa: e.target.value })}
                        placeholder="عنوان فارسی مجموعه"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={col.titleEn || ''}
                        onChange={(e) => patchCollection(col.id, { titleEn: e.target.value })}
                        placeholder="English Title"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                      />
                      <input
                        type="text"
                        value={col.descriptionFa || ''}
                        onChange={(e) =>
                          patchCollection(col.id, { descriptionFa: e.target.value })
                        }
                        placeholder="توضیح کوتاه فارسی"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={col.descriptionEn || ''}
                        onChange={(e) =>
                          patchCollection(col.id, { descriptionEn: e.target.value })
                        }
                        placeholder="Short EN description"
                        className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                      />
                    </div>

                    {isExpanded && (
                      <div className="pt-3 border-t border-slate-100 dark:border-zinc-800 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="relative">
                            <Search className="h-3.5 w-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              type="text"
                              value={colProductSearch}
                              onChange={(e) => setColProductSearch(e.target.value)}
                              placeholder="جستجوی محصول برای افزودن یا حذف از مجموعه..."
                              className="w-full pr-8 pl-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                            />
                          </div>
                          <select
                            value={colProductCatFilter}
                            onChange={(e) => setColProductCatFilter(e.target.value)}
                            className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                          >
                            <option value="all">همه دسته‌های اصلی</option>
                            {mainCategories.map((mc) => (
                              <option key={mc.id} value={mc.id}>
                                {mc.nameFa}
                              </option>
                            ))}
                          </select>
                        </div>

                        {menuProductEntries.length === 0 ? (
                          <div className="text-xs text-slate-500 text-center py-4">
                            ابتدا محصولاتی را در تب «محصولات» به کاتالوگ اضافه کنید.
                          </div>
                        ) : (
                          <div className="max-h-64 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-0.5">
                            {pickerProducts.map(({ product, setting }) => {
                              const selected = col.productIds.includes(product.id);
                              const pathLabel = getCategoryFullLabelFa(
                                menuCategories,
                                setting.menuCategoryId,
                                setting.menuSubcategoryId
                              );
                              return (
                                <button
                                  key={product.id}
                                  type="button"
                                  onClick={() => toggleProductInCollection(col.id, product.id)}
                                  className={`text-right p-2.5 rounded-xl border transition-all cursor-pointer flex items-start justify-between gap-2 ${
                                    selected
                                      ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 dark:border-amber-600 text-slate-900 dark:text-white'
                                      : 'bg-slate-50/70 dark:bg-zinc-900/50 border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:border-amber-300'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold truncate">
                                      {setting.nameFaOverride || product.name}
                                    </div>
                                    <div className="text-[10px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                                      {pathLabel}
                                    </div>
                                  </div>
                                  <span
                                    className={`h-5 w-5 rounded-md flex items-center justify-center shrink-0 border ${
                                      selected
                                        ? 'bg-amber-600 border-amber-600 text-white'
                                        : 'border-slate-300 dark:border-zinc-700'
                                    }`}
                                  >
                                    {selected && <Check className="h-3.5 w-3.5" />}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
