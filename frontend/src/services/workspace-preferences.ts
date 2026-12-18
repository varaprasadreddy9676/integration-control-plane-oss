import * as api from './api';
import { isSensitiveKey, isSensitiveValue } from '../utils/workspace-storage';

export type WorkspaceFilterScalar = string | number | boolean;
export type WorkspaceFilterValue = WorkspaceFilterScalar | WorkspaceFilterScalar[];
export type WorkspaceFilters = Record<string, WorkspaceFilterValue>;

export interface ColumnPreferences {
  visibility: Record<string, boolean>;
  order: string[];
  widths: Record<string, number>;
}

export interface InspectorPreferences {
  size?: number;
  section?: string;
}

export interface RecentlyViewedItem {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  path: string;
  viewedAt: string;
}

export interface WorkspacePreferences {
  filters: WorkspaceFilters;
  columns: ColumnPreferences;
  inspector: InspectorPreferences;
  recentlyViewed: RecentlyViewedItem[];
}

export type WorkspacePreferencesPatch = Partial<WorkspacePreferences>;

export interface WorkspaceScope {
  userId: string;
  orgId: number;
}

const ORG_BOUND_FILTER_KEY_PATTERN =
  /(?:Id|Ids)$|^(?:selected|selectedIds|preview|previewId|detail|detailId|inspector|page)$/i;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const SECTION_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PATTERN = /(?:\+?\d[\d\s()-]{7,}\d)/g;

export function createEmptyWorkspacePreferences(): WorkspacePreferences {
  return {
    filters: {},
    columns: {
      visibility: {},
      order: [],
      widths: {},
    },
    inspector: {},
    recentlyViewed: [],
  };
}

function sanitizeScalar(value: unknown): WorkspaceFilterScalar | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim().slice(0, 128);
    if (!trimmed || isSensitiveValue(trimmed)) return undefined;
    return trimmed;
  }
  return undefined;
}

export function sanitizeWorkspaceFilters(
  rawFilters: unknown,
  { compatibleOnly = false }: { compatibleOnly?: boolean } = {}
): WorkspaceFilters {
  if (!rawFilters || typeof rawFilters !== 'object' || Array.isArray(rawFilters)) {
    return {};
  }

  const out: WorkspaceFilters = {};
  for (const [rawKey, rawValue] of Object.entries(rawFilters as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || key.length > 64) continue;
    if (isSensitiveKey(key)) continue;
    if (compatibleOnly && ORG_BOUND_FILTER_KEY_PATTERN.test(key)) continue;

    if (Array.isArray(rawValue)) {
      const items = rawValue
        .slice(0, 25)
        .map(sanitizeScalar)
        .filter((item): item is WorkspaceFilterScalar => {
          if (item === undefined) return false;
          if (compatibleOnly && typeof item === 'string' && OBJECT_ID_PATTERN.test(item)) return false;
          return true;
        });
      if (items.length > 0) {
        out[key] = items;
      }
      continue;
    }

    if (rawValue && typeof rawValue === 'object') continue;
    const scalar = sanitizeScalar(rawValue);
    if (scalar === undefined) continue;
    if (compatibleOnly && typeof scalar === 'string' && OBJECT_ID_PATTERN.test(scalar)) continue;
    out[key] = scalar;
  }

  return out;
}

export function sanitizeColumnPreferences(rawColumns: unknown): ColumnPreferences {
  const base: ColumnPreferences = { visibility: {}, order: [], widths: {} };
  if (!rawColumns || typeof rawColumns !== 'object' || Array.isArray(rawColumns)) {
    return base;
  }

  const input = rawColumns as Record<string, unknown>;
  if (input.visibility && typeof input.visibility === 'object' && !Array.isArray(input.visibility)) {
    for (const [rawKey, val] of Object.entries(input.visibility as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (key && key.length <= 64 && typeof val === 'boolean') {
        base.visibility[key] = val;
      }
    }
  }

  if (Array.isArray(input.order)) {
    const seen = new Set<string>();
    for (const rawKey of input.order) {
      if (typeof rawKey !== 'string') continue;
      const key = rawKey.trim();
      if (!key || key.length > 64 || seen.has(key)) continue;
      seen.add(key);
      base.order.push(key);
    }
  }

  if (input.widths && typeof input.widths === 'object' && !Array.isArray(input.widths)) {
    for (const [rawKey, val] of Object.entries(input.widths as Record<string, unknown>)) {
      const key = rawKey.trim();
      const num = Number(val);
      if (key && key.length <= 64 && Number.isFinite(num)) {
        base.widths[key] = Math.round(Math.min(1200, Math.max(48, num)));
      }
    }
  }

  return base;
}

export function sanitizeInspectorPreferences(rawInspector: unknown): InspectorPreferences {
  if (!rawInspector || typeof rawInspector !== 'object' || Array.isArray(rawInspector)) {
    return {};
  }

  const input = rawInspector as Record<string, unknown>;
  const out: InspectorPreferences = {};

  if (input.size !== undefined && input.size !== null) {
    const size = Number(input.size);
    if (Number.isFinite(size)) {
      out.size = Math.round(Math.min(1200, Math.max(20, size)));
    }
  }

  if (typeof input.section === 'string') {
    const section = input.section.trim();
    if (SECTION_SLUG_PATTERN.test(section)) {
      out.section = section;
    }
  }

  return out;
}

function redactText(value: unknown, maxLength = 140): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().slice(0, maxLength);
  if (!trimmed) return '';
  return trimmed
    .replace(EMAIL_PATTERN, '[redacted]')
    .replace(PHONE_PATTERN, '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
}

export function sanitizeRecentlyViewedItem(
  rawItem: Partial<RecentlyViewedItem> & { id: string; type: string; title: string; path: string }
): RecentlyViewedItem | null {
  const id = String(rawItem.id ?? '').trim().slice(0, 128);
  const type = String(rawItem.type ?? '').trim().toLowerCase().slice(0, 48);
  const title = redactText(rawItem.title, 140);
  const rawPath = String(rawItem.path ?? '').trim();
  const [pathname] = rawPath.split(/[?#]/, 1);

  if (!id || !type || !title || !pathname.startsWith('/') || pathname.startsWith('//')) {
    return null;
  }

  const subtitle = rawItem.subtitle ? redactText(rawItem.subtitle, 140) : '';
  const parsedDate = rawItem.viewedAt ? new Date(rawItem.viewedAt) : new Date();
  const viewedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();

  return {
    id,
    type,
    title,
    ...(subtitle ? { subtitle } : {}),
    path: pathname,
    viewedAt,
  };
}

export function normalizePreferencesResponse(raw: unknown): WorkspacePreferences {
  if (!raw || typeof raw !== 'object') return createEmptyWorkspacePreferences();
  const record = raw as Record<string, unknown>;
  const prefs = (record.preferences && typeof record.preferences === 'object' ? record.preferences : record) as Record<
    string,
    unknown
  >;

  const recentlyViewed = Array.isArray(prefs.recentlyViewed)
    ? prefs.recentlyViewed
        .map((item) =>
          item && typeof item === 'object'
            ? sanitizeRecentlyViewedItem(item as RecentlyViewedItem)
            : null
        )
        .filter((item): item is RecentlyViewedItem => item !== null)
        .slice(0, 20)
    : [];

  return {
    filters: sanitizeWorkspaceFilters(prefs.filters),
    columns: sanitizeColumnPreferences(prefs.columns),
    inspector: sanitizeInspectorPreferences(prefs.inspector),
    recentlyViewed,
  };
}

export function applyColumnPreferences<T extends { key?: React.Key; width?: number | string }>(
  columns: T[],
  prefs: ColumnPreferences,
  { pinnedKeys = [] }: { pinnedKeys?: string[] } = {}
): T[] {
  const pinnedSet = new Set(pinnedKeys);
  const orderIndex = new Map<string, number>();
  prefs.order.forEach((key, index) => orderIndex.set(key, index));

  const visible = columns.filter((column) => {
    const key = column.key !== undefined ? String(column.key) : '';
    if (!key || pinnedSet.has(key)) return true;
    return prefs.visibility[key] !== false;
  });

  const sorted =
    prefs.order.length === 0
      ? visible
      : [...visible].sort((a, b) => {
          const keyA = a.key !== undefined ? String(a.key) : '';
          const keyB = b.key !== undefined ? String(b.key) : '';
          const idxA = orderIndex.has(keyA) ? orderIndex.get(keyA)! : Number.MAX_SAFE_INTEGER;
          const idxB = orderIndex.has(keyB) ? orderIndex.get(keyB)! : Number.MAX_SAFE_INTEGER;
          if (idxA !== idxB) return idxA - idxB;
          return 0;
        });

  return sorted.map((column) => {
    const key = column.key !== undefined ? String(column.key) : '';
    const savedWidth = key ? prefs.widths[key] : undefined;
    return typeof savedWidth === 'number' ? { ...column, width: savedWidth } : column;
  });
}

function getApiRequestFn(): typeof api.apiRequest | null {
  return typeof api.apiRequest === 'function' ? api.apiRequest : null;
}

export async function fetchWorkspacePreferences(
  view: string,
  _scope?: WorkspaceScope
): Promise<WorkspacePreferences> {
  const requester = getApiRequestFn();
  if (!requester) return createEmptyWorkspacePreferences();
  const payload = await requester<{ preferences?: WorkspacePreferences }>(
    `/workspace-preferences/${encodeURIComponent(view)}`
  );
  return normalizePreferencesResponse(payload);
}

export async function saveWorkspacePreferences(
  view: string,
  patch: WorkspacePreferencesPatch,
  _scope?: WorkspaceScope
): Promise<WorkspacePreferences> {
  const requester = getApiRequestFn();
  if (!requester) return normalizePreferencesResponse(patch);
  const payload = await requester<{ preferences?: WorkspacePreferences }>(
    `/workspace-preferences/${encodeURIComponent(view)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    }
  );
  return normalizePreferencesResponse(payload);
}

export async function patchWorkspacePreferences(
  view: string,
  patch: WorkspacePreferencesPatch,
  _scope?: WorkspaceScope
): Promise<WorkspacePreferences> {
  const requester = getApiRequestFn();
  if (!requester) return normalizePreferencesResponse(patch);
  const payload = await requester<{ preferences?: WorkspacePreferences }>(
    `/workspace-preferences/${encodeURIComponent(view)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );
  return normalizePreferencesResponse(payload);
}

export async function recordWorkspaceRecentlyViewed(
  view: string,
  item: Omit<RecentlyViewedItem, 'viewedAt'> & { viewedAt?: string },
  _scope?: WorkspaceScope
): Promise<WorkspacePreferences> {
  const sanitized = sanitizeRecentlyViewedItem(item);
  if (!sanitized) return createEmptyWorkspacePreferences();
  const requester = getApiRequestFn();
  if (!requester) return { ...createEmptyWorkspacePreferences(), recentlyViewed: [sanitized] };
  const payload = await requester<{ preferences?: WorkspacePreferences }>(
    `/workspace-preferences/${encodeURIComponent(view)}/recent`,
    {
      method: 'POST',
      body: JSON.stringify(sanitized),
    }
  );
  return normalizePreferencesResponse(payload);
}

export async function deleteWorkspacePreferences(
  view: string,
  _scope?: WorkspaceScope
): Promise<WorkspacePreferences> {
  const requester = getApiRequestFn();
  if (!requester) return createEmptyWorkspacePreferences();
  const payload = await requester<{ preferences?: WorkspacePreferences }>(
    `/workspace-preferences/${encodeURIComponent(view)}`,
    {
      method: 'DELETE',
    }
  );
  return normalizePreferencesResponse(payload);
}
