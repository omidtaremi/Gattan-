/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Period } from '../types';
import type {
  ExistingOpeningInfo,
  OpeningFinancialRow,
  OpeningInventoryRow,
} from '../utils/periodOpeningEngine';
import { getAuthToken, getSyncBranchId } from './postgresSyncService';

function buildHeaders(): Record<string, string> {
  const token = getAuthToken();
  const branchId = getSyncBranchId();
  return {
    'Content-Type': 'application/json',
    'X-Branch-Id': branchId,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function parseJsonSafe(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return { ok: false, error: `پاسخ نامعتبر از سرور (کد ${res.status})` };
  }
}

export async function lockPeriodApi(
  periodId: string,
  reason: string
): Promise<{ ok: boolean; period?: Period; periods?: Period[]; versions?: Record<string, number>; error?: string }> {
  const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/lock`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ reason }),
  });
  const data = await parseJsonSafe(res);
  return { ok: Boolean(res.ok && data?.ok), ...data };
}

export async function unlockPeriodApi(
  periodId: string,
  reason: string
): Promise<{ ok: boolean; period?: Period; periods?: Period[]; versions?: Record<string, number>; error?: string }> {
  const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/unlock`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ reason }),
  });
  const data = await parseJsonSafe(res);
  return { ok: Boolean(res.ok && data?.ok), ...data };
}

export async function setDefaultPeriodApi(
  periodId: string
): Promise<{ ok: boolean; period?: Period; periods?: Period[]; versions?: Record<string, number>; error?: string }> {
  const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/set-default`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({}),
  });
  const data = await parseJsonSafe(res);
  return { ok: Boolean(res.ok && data?.ok), ...data };
}

export async function previewOpeningPeriodApi(
  sourcePeriodId: string,
  targetPeriodId: string
): Promise<{
  ok: boolean;
  serverFinancialRows?: OpeningFinancialRow[];
  serverInventoryRows?: OpeningInventoryRow[];
  serverExistingOpening?: Partial<ExistingOpeningInfo>;
  error?: string;
}> {
  const res = await fetch('/api/periods/opening/preview', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify({ sourcePeriodId, targetPeriodId }),
  });
  const data = await parseJsonSafe(res);
  return { ok: Boolean(res.ok && data?.ok), ...data };
}

export async function executeOpeningPeriodApi(payload: {
  sourcePeriodId: string;
  targetPeriodId: string;
  targetStartDate?: string;
  includeFinancialOpening: boolean;
  includeInventoryOpening: boolean;
  financialRows: OpeningFinancialRow[];
  inventoryRows: OpeningInventoryRow[];
  replaceExistingOpening: boolean;
}): Promise<{
  ok: boolean;
  status?: number;
  code?: string;
  financialVoucherId?: string;
  financialVoucherNo?: string;
  inventoryMovementCount?: number;
  replacedPreviousOpening?: boolean;
  error?: string;
}> {
  const res = await fetch('/api/periods/opening/execute', {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe(res);
  return { ok: Boolean(res.ok && data?.ok), status: res.status, ...data };
}
