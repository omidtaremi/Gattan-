/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Clean individual-focused modal for viewing and toggling an employee's authorized
 * production sections grouped under each department as clickable tag/chip buttons,
 * with 1-click copy from a similar colleague via SearchableSelect.
 */

import React, { useMemo, useState } from 'react';
import { Check, Copy, Sparkles, UserCheck } from 'lucide-react';
import type { Department, Personnel, ProductionSection } from '../../types';
import { UnifiedModal, ErpButton } from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { toPersianDigits } from '../../utils/persianUtils';

export interface PersonnelCapabilityModalProps {
  open: boolean;
  employee: Personnel | null;
  allEmployees: Personnel[];
  departments: Department[];
  sections: ProductionSection[];
  capabilities: string[];
  getEmployeeCapabilities: (emp: Personnel) => string[];
  onToggleSection: (empCode: string, sectionId: string) => void;
  onSelectAllInDept: (empCode: string, sectionIds: string[]) => void;
  onCopyFromColleague: (targetEmpCode: string, sourceCaps: string[], sourceName: string) => void;
  onClose: () => void;
}

export const PersonnelCapabilityModal: React.FC<PersonnelCapabilityModalProps> = ({
  open,
  employee,
  allEmployees,
  departments,
  sections,
  capabilities,
  getEmployeeCapabilities,
  onToggleSection,
  onSelectAllInDept,
  onCopyFromColleague,
  onClose,
}) => {
  const [sourceEmpCode, setSourceEmpCode] = useState('');

  const groupedSections = useMemo(() => {
    const deptById = new Map<string, Department>();
    departments.forEach((d) => deptById.set(d.id, d));

    const groups = new Map<string, { deptId: string; deptName: string; sections: ProductionSection[] }>();
    sections.forEach((sec) => {
      const dId = sec.departmentCategoryId || '__other__';
      const dName = sec.departmentCategoryId
        ? deptById.get(sec.departmentCategoryId)?.name || 'سایر بخش‌ها'
        : 'بخش‌های مستقل';
      if (!groups.has(dId)) {
        groups.set(dId, { deptId: dId, deptName: dName, sections: [] });
      }
      groups.get(dId)!.sections.push(sec);
    });
    return Array.from(groups.values());
  }, [departments, sections]);

  const colleagueOptions = useMemo(() => {
    if (!employee) return [];
    return allEmployees
      .filter((e) => e.employeeCode && e.employeeCode !== employee.employeeCode)
      .map((e) => {
        const count = getEmployeeCapabilities(e).length;
        return {
          value: e.employeeCode,
          label: e.fullName || e.employeeCode,
          subLabel: `کد: ${toPersianDigits(e.employeeCode)} · ${toPersianDigits(count)} بخش مجاز`,
        };
      });
  }, [allEmployees, employee, getEmployeeCapabilities]);

  if (!employee) return null;

  const capSet = new Set(capabilities);
  const primaryId = capabilities[0];

  const handleCopyClick = () => {
    if (!sourceEmpCode) return;
    const src = allEmployees.find((e) => e.employeeCode === sourceEmpCode);
    if (!src) return;
    const srcCaps = getEmployeeCapabilities(src);
    onCopyFromColleague(employee.employeeCode, srcCaps, src.fullName || src.employeeCode);
    setSourceEmpCode('');
  };

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title={`توانمندی‌های مجاز: ${employee.fullName}`}
      subtitle={`کد پرسنلی: ${toPersianDigits(employee.employeeCode)} · ${toPersianDigits(capabilities.length)} بخش مجاز`}
      icon={UserCheck}
      maxWidth="2xl"
      footer={
        <div className="flex items-center justify-between w-full gap-2">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            اولین بخش انتخاب‌شده به‌عنوان <strong className="text-emerald-600 dark:text-emerald-400">بخش اصلی</strong> در نظر گرفته می‌شود.
          </span>
          <ErpButton variant="primary" size="sm" onClick={onClose}>
            تأیید و بستن
          </ErpButton>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        {/* Copy from similar colleague */}
        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-col sm:flex-row sm:items-end gap-2.5">
          <div className="flex-1 min-w-0">
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
              کپی سریع توانمندی‌ها از همکار مشابه
            </label>
            <SearchableSelect
              options={colleagueOptions}
              value={sourceEmpCode}
              onChange={setSourceEmpCode}
              placeholder="انتخاب همکار مشابه..."
              searchPlaceholder="جستجوی نام یا کد پرسنلی..."
            />
          </div>
          <ErpButton
            variant="secondary"
            size="sm"
            disabled={!sourceEmpCode}
            icon={<Copy className="w-3.5 h-3.5" />}
            onClick={handleCopyClick}
          >
            کپی توانمندی‌ها
          </ErpButton>
        </div>

        {/* Grouped department -> clickable chips */}
        {groupedSections.length === 0 ? (
          <div className="text-center py-8 text-slate-500">هیچ بخش تولیدی تعریف نشده است.</div>
        ) : (
          <div className="space-y-3">
            {groupedSections.map((group) => {
              const groupIds = group.sections.map((s) => s.id);
              const selectedInGroup = groupIds.filter((id) => capSet.has(id)).length;
              const allSelected = selectedInGroup === groupIds.length && groupIds.length > 0;
              return (
                <div
                  key={group.deptId}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-black text-slate-800 dark:text-slate-100 flex items-center gap-2">
                      <span>{group.deptName}</span>
                      <span className="text-[10.5px] font-bold text-slate-500 tabular-nums">
                        ({toPersianDigits(selectedInGroup)} از {toPersianDigits(groupIds.length)})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectAllInDept(employee.employeeCode, groupIds)}
                      className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      {allSelected ? 'حذف همه بخش‌های این دپارتمان' : 'انتخاب همه بخش‌های این دپارتمان'}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {group.sections.map((sec) => {
                      const active = capSet.has(sec.id);
                      const isPrimary = active && primaryId === sec.id;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          onClick={() => onToggleSection(employee.employeeCode, sec.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                            isPrimary
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-600 text-emerald-700 dark:text-emerald-300'
                              : active
                                ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-400 dark:border-indigo-600 text-indigo-700 dark:text-indigo-300'
                                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-400 dark:hover:border-slate-500'
                          }`}
                        >
                          {isPrimary ? (
                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                          ) : active ? (
                            <Sparkles className="w-3 h-3" />
                          ) : null}
                          <span>{sec.name}</span>
                          {isPrimary && (
                            <span className="text-[9.5px] opacity-80">(اصلی)</span>
                          )}
                          {sec.startTime && sec.endTime && (
                            <span className="text-[10px] opacity-65 tabular-nums font-normal">
                              {toPersianDigits(sec.startTime)}–{toPersianDigits(sec.endTime)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </UnifiedModal>
  );
};
