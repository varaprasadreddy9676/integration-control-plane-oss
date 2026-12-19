import { apiRequest } from './api';

export type ViewRange =
  | { kind: 'relative'; preset: 'today' | 'yesterday' | 'last_7d' | 'last_30d' }
  | { kind: 'absolute'; start: string; end: string }
  | { kind: 'all' };

export interface SavedView {
  id: string;
  list: string;
  name: string;
  filters: Record<string, string | number | boolean>;
  dateRange: ViewRange;
  sort: { field: string; order: 'asc' | 'desc' } | null;
  columns: { visibility: Record<string, boolean>; order: string[] };
  shared: boolean;
  mine: boolean;
  updatedAt: string;
}

export type SavedViewInput = Pick<SavedView, 'name' | 'filters' | 'dateRange'> &
  Partial<Pick<SavedView, 'sort' | 'columns' | 'shared'>> & { list: string };

export const listSavedViews = (list: string): Promise<{ canShare: boolean; views: SavedView[] }> =>
  apiRequest(`/saved-views?list=${encodeURIComponent(list)}`);

export const createSavedView = (input: SavedViewInput): Promise<SavedView> =>
  apiRequest('/saved-views', { method: 'POST', body: JSON.stringify(input) });

export const deleteSavedView = (id: string): Promise<{ deleted: boolean }> =>
  apiRequest(`/saved-views/${encodeURIComponent(id)}`, { method: 'DELETE' });
