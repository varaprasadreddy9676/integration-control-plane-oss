'use strict';

const express = require('express');
const request = require('supertest');

const mockFindOne = jest.fn();
const mockSend = jest.fn();
const mockSummary = jest.fn();
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn(), info: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDb: () => ({ collection: () => ({ findOne: mockFindOne }) }) }));
jest.mock('../../src/config', () => ({ security: {}, sending: { paused: false } }));
jest.mock('../../src/middleware/auth', () => ({ requireEntity: (_req, _res, next) => next() }));
jest.mock('../../src/services/daily-reports-scheduler', () => ({ sendDailyReport: mockSend }));
jest.mock('../../src/data', () => ({ getDashboardSummary: mockSummary }));

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: 'u1', role: 'ORG_ADMIN', orgId: 1 };
  req.orgId = 1;
  next();
});
app.use('/daily-reports', require('../../src/routes/daily-reports'));
app.use(require('../../src/middleware/error-handler'));

describe('daily report', () => {
  it('sends a test report with the saved configuration', async () => {
    const saved = { orgId: 1, enabled: true, recipients: ['a@example.com'] };
    mockFindOne.mockResolvedValue(saved);
    mockSend.mockResolvedValue({ success: true, recipients: saved.recipients, messageId: 'm1' });
    const res = await request(app).post('/daily-reports/test').send({});
    expect(res.status).toBe(200);
    expect(mockSend).toHaveBeenCalledWith(saved);
  });

  it('does not report zeros when the figures cannot be read', async () => {
    mockSummary.mockRejectedValue(new Error('Database is not reachable'));
    await expect(require('../../src/services/dashboard-capture').getDashboardSummary({ orgId: 1 })).rejects.toThrow('not reachable');
  });
});
