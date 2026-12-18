'use strict';

// Issue #20: the lookups export uses the filters the screen uses (type, status, hierarchy, search),
// and its written count is the number of rows in the file.

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

const mockFind = jest.fn();
const mockCursor = { sort: jest.fn().mockReturnThis(), batchSize: jest.fn().mockReturnThis(), close: jest.fn(), hint: jest.fn().mockReturnThis(),
  [Symbol.asyncIterator]: async function* () { yield* []; } };
const mockLookupsCollection = { find: (...args) => { mockFind(...args); return mockCursor; } };
const mockJobsDocs = [];
const mockJobs = {
  createIndex: jest.fn().mockResolvedValue(undefined),
  insertOne: jest.fn(async (doc) => { mockJobsDocs.push(doc); }),
  findOneAndUpdate: jest.fn(async () => ({ value: mockJobsDocs[0] })),
  findOne: jest.fn().mockResolvedValue(null),
  updateOne: jest.fn(async (_filter, update) => { Object.assign(mockJobsDocs[0], update.$set); }),
};
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: (name) => (name === 'lookup_export_jobs' ? mockJobs : mockLookupsCollection) })),
  isConnected: jest.fn(() => true),
  toObjectId: jest.fn(),
}));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/data/helpers', () => ({
  useMongo: jest.fn(() => true),
  normalizeOrgId: jest.fn((orgId) => Number(orgId)),
  addOrgScope: jest.fn((query, orgId) => Object.assign(query, { orgId: Number(orgId) })),
  buildOrgScopeQuery: jest.fn((orgId) => ({ orgId })),
  fallbackDisabledError: jest.fn(),
}));
jest.mock('../../src/utils/index-hints', () => ({ applyCursorHint: (cursor) => cursor }));

const { streamLookupsForExport } = require('../../src/data/lookups');

describe('streamLookupsForExport builds the screen\'s predicate', () => {
  beforeEach(() => mockFind.mockClear());
  const queryFor = async (filters) => {
    await streamLookupsForExport(33, filters, async () => {});
    return mockFind.mock.calls.at(-1)[0];
  };

  it('no status chosen means every mapping, active or not', async () => {
    expect(await queryFor({})).not.toHaveProperty('isActive');
    expect(await queryFor({ isActive: false })).toMatchObject({ isActive: false });
  });

  it('search is a case-insensitive substring of the ids, labels and type, like the screen', async () => {
    const query = await queryFor({ search: 'Out.patient' });
    const fields = query.$and[0].$or.map((clause) => Object.keys(clause)[0]);
    expect(fields).toEqual(['source.id', 'target.id', 'type', 'source.label', 'target.label']);
    const pattern = query.$and[0].$or[0]['source.id'];
    expect(pattern.test('x OUT.PATIENT y')).toBe(true);
    expect(pattern.test('outXpatient')).toBe(false); // the dot is literal
  });

  it('hierarchy: parent is the organisation-wide mappings, entity is per-unit ones', async () => {
    expect((await queryFor({ hierarchy: 'parent' })).$and).toEqual([{ orgUnitRid: { $in: [null] } }, { entityRid: { $in: [null] } }]);
    expect((await queryFor({ hierarchy: 'entity' })).$and[0].$or).toEqual([{ orgUnitRid: { $nin: [null] } }, { entityRid: { $nin: [null] } }]);
    expect(await queryFor({})).not.toHaveProperty('$and');
  });
});

describe('GET /lookups/export', () => {
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 'admin-1', role: 'SUPER_ADMIN' }; next(); });
  app.use('/api/v1/lookups', require('../../src/routes/lookups'));

  beforeEach(() => { mockJobsDocs.length = 0; jest.clearAllMocks(); });

  it('hands the screen\'s filters to the job, and does not default to active only', async () => {
    await request(app).get('/api/v1/lookups/export?orgId=33&type=ICD&hierarchy=parent&search=out&format=csv');
    expect(mockJobs.insertOne).toHaveBeenCalledWith(expect.objectContaining({
      filters: expect.objectContaining({ type: 'ICD', hierarchy: 'parent', search: 'out', isActive: undefined }),
    }));
  });

  it('ignores a hierarchy it does not know', async () => {
    await request(app).get('/api/v1/lookups/export?orgId=33&hierarchy=everything&format=csv');
    expect(mockJobs.insertOne.mock.calls[0][0].filters.hierarchy).toBeUndefined();
  });

  it('the job\'s written count is the number of rows in the file', async () => {
    const lookups = Array.from({ length: 6 }, (_, i) => ({
      id: `m${i}`, type: 'VISIT_TYPE', source: { id: `S${i}`, label: `Source ${i}` }, target: { id: `T${i}`, label: `Target ${i}` },
      orgUnitRid: null, isActive: true, usageCount: 0,
    }));
    mockCursor[Symbol.asyncIterator] = async function* () {
      for (const lookup of lookups) yield { _id: { toString: () => lookup.id }, ...lookup, createdAt: new Date(), updatedAt: new Date() };
    };
    await request(app).get('/api/v1/lookups/export?orgId=33&format=csv');
    await new Promise((resolve) => setTimeout(resolve, 100)); // the job starts after the response
    const job = mockJobsDocs[0];
    expect(job.status).toBe('COMPLETED');
    const file = fs.readFileSync(job.filePath, 'utf8');
    const rows = file.split('\n').filter(Boolean);
    expect(rows.length - 1).toBe(6); // minus the header
    expect(job.processedRecords).toBe(6);
    fs.rmSync(job.filePath, { force: true });
  });
});
