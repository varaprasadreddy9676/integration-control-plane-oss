'use strict';

const express = require('express');
const request = require('supertest');

describe('list search length cap', () => {
  it('rejects search longer than 256 characters with a clear 400 response', async () => {
    const app = express();
    app.get('/logs', require('../../src/middleware/search-length-cap'), (_req, res) => res.json({ ok: true }));
    const response = await request(app).get(`/logs?search=${'x'.repeat(257)}`);
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/256/);
  });
});
