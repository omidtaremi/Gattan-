/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Single fail-closed environment mode helper shared across server entrypoints & routes.
 * Without PostgreSQL, routes fail closed (503) unless local dev explicitly opts in via
 * ALLOW_DEV_NO_PG=true and NODE_ENV/APP_ENV is not production.
 */

import fs from 'node:fs';
import path from 'node:path';

export function isExplicitProductionEnv(): boolean {
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  const appEnv = String(process.env.APP_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'production' || appEnv === 'production') return true;
  const hasBuiltDist = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
  if (process.env.npm_lifecycle_event === 'start' && hasBuiltDist) return true;
  if (Boolean(process.env.K_SERVICE) && nodeEnv !== 'development' && hasBuiltDist) return true;
  return false;
}

/**
 * Returns true whenever production safeguards must apply (fail-closed by default).
 * Only returns false when NOT explicitly production AND ALLOW_DEV_NO_PG=true is set.
 */
export function isProductionEnvMode(): boolean {
  if (isExplicitProductionEnv()) return true;
  const allowDevNoPg = String(process.env.ALLOW_DEV_NO_PG || '').trim().toLowerCase() === 'true';
  return !allowDevNoPg;
}

export const isProductionEnv: boolean = isProductionEnvMode();
