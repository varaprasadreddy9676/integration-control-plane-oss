import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bulkDeleteLookups, getLookups, importLookups } from '../services/api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('lookup answers', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  const file = new File(['a'], 'codes.csv');

  it('uses the number of all mappings, not of the ones in this answer', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, data: [{}, {}], count: 2, pagination: { total: 2500 } }));
    expect((await getLookups()).total).toBe(2500);
  });

  it('returns how many mappings were deleted', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, data: { deletedCount: 1, failedIds: ['b'] } }));
    expect(await bulkDeleteLookups(['a', 'b'])).toEqual({ deletedCount: 1, failedIds: ['b'] });
  });

  it('turns an import answer into added, replaced and left out', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, data: { insertedCount: 5, updatedCount: 2, errors: [{ sourceId: 'X', error: 'bad' }], totalRows: 7, parseErrors: [{ row: 3, error: 'empty' }] } }));
    expect(await importLookups(file, { type: 'T' })).toEqual({
      imported: 3, updated: 2, skipped: 2, errors: [{ row: 3, error: 'empty' }, { sourceId: 'X', error: 'bad' }],
    });
  });

  it('keeps the row problems of a refused file', async () => {
    fetchMock.mockResolvedValue(json(400, { success: false, error: 'No valid lookups found in file', errors: [{ row: 2, error: 'empty' }] }));
    await expect(importLookups(file, { type: 'T' })).rejects.toMatchObject({ details: { errors: [{ row: 2, error: 'empty' }] } });
  });
});
