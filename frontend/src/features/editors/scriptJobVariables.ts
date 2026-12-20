/**
 * Script Job environment variable state model (#35).
 * Variables are strictly Unset, Stored, Replaced, or Removed — never a round-tripped mask.
 */

export type ScriptVarState = 'unset' | 'stored' | 'replaced' | 'removed';

export interface ScriptVarRow {
  key: string;
  state: ScriptVarState;
  pendingValue?: string;
}

export interface EnvVarDraftChange {
  key: string;
  action: 'replace' | 'remove' | 'keep';
  value?: string;
}

const SECRET_MASK = '********';

export function buildScriptVarRows(
  liveRows: Array<{ key?: string; hasValue?: boolean }> = [],
  draftStates: Array<{ key: string; state: ScriptVarState }> = []
): ScriptVarRow[] {
  const byKey = new Map<string, ScriptVarRow>();
  for (const row of liveRows) {
    const key = String(row?.key || '').trim().toUpperCase();
    if (!key) continue;
    byKey.set(key, { key, state: row.hasValue === false ? 'unset' : 'stored' });
  }
  for (const draft of draftStates) {
    const key = String(draft?.key || '').trim().toUpperCase();
    if (!key) continue;
    byKey.set(key, { key, state: draft.state });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function applyScriptVarChange(
  rows: ScriptVarRow[],
  rawKey: string,
  state: ScriptVarState,
  pendingValue?: string
): ScriptVarRow[] {
  const key = String(rawKey || '').trim().toUpperCase();
  if (!key) return rows;
  const safeValue = pendingValue === SECRET_MASK ? '' : pendingValue;
  const next = rows.filter((r) => r.key !== key);
  next.push({
    key,
    state,
    ...(state === 'replaced' && safeValue !== undefined ? { pendingValue: safeValue } : {}),
  });
  return next.sort((a, b) => a.key.localeCompare(b.key));
}

export function buildEnvVarDraftPayload(rows: ScriptVarRow[]): EnvVarDraftChange[] {
  const changes: EnvVarDraftChange[] = [];
  for (const row of rows) {
    const key = String(row.key || '').trim().toUpperCase();
    if (!key) continue;
    if (row.state === 'replaced') {
      const value = row.pendingValue;
      if (!value || value === SECRET_MASK) continue;
      changes.push({ key, action: 'replace', value });
    } else if (row.state === 'removed') {
      changes.push({ key, action: 'remove' });
    }
  }
  return changes;
}

export function scriptVarStateLabel(state: ScriptVarState): string {
  switch (state) {
    case 'stored':
      return 'Stored';
    case 'replaced':
      return 'Replaced';
    case 'removed':
      return 'Will remove on publish';
    default:
      return 'Unset';
  }
}
