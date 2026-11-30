'use strict';

const { boundStoredDocument } = require('../../src/utils/bounded-body');

describe('bounded stored bodies', () => {
  it('keeps head and tail with the original byte count and sha256 for ASCII', () => {
    const bounded = boundStoredDocument({ requestPayload: 'abcdefghij' }, { fieldLimit: 6, documentBudget: 100 });
    expect(bounded.requestPayload).toMatchObject({ truncated: true, originalBytes: 10, head: 'abc', tail: 'hij' });
    expect(bounded.requestPayload.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('never cuts through a multibyte UTF-8 sequence', () => {
    const bounded = boundStoredDocument({ request: { body: 'ééééé' } }, { fieldLimit: 5, documentBudget: 100 });
    expect(bounded.request.body.head + bounded.request.body.tail).toBe('éé');
    expect(bounded.request.body.originalBytes).toBe(10);
  });

  it('stores truncated nested JSON as a valid marker object with JSON source metadata', () => {
    const bounded = boundStoredDocument({ response: { body: { patient: { name: 'A'.repeat(50) } } } }, { fieldLimit: 20, documentBudget: 100 });
    expect(bounded.response.body).toMatchObject({ truncated: true, contentType: 'application/json' });
    expect(() => JSON.stringify(bounded)).not.toThrow();
  });

  it('identifies JSON strings in response bodies when it adds a truncation marker', () => {
    const bounded = boundStoredDocument({ responseBody: JSON.stringify({ message: 'x'.repeat(100) }) }, { fieldLimit: 16, documentBudget: 100 });
    expect(bounded.responseBody).toMatchObject({ truncated: true, contentType: 'application/json' });
  });

  it('treats binary-looking strings as UTF-8 text and preserves a verifiable digest', () => {
    const source = Buffer.from([0, 1, 2, 255]).toString('base64');
    const bounded = boundStoredDocument({ responseBody: source }, { fieldLimit: 4, documentBudget: 100 });
    expect(bounded.responseBody.originalBytes).toBe(Buffer.byteLength(source));
    expect(bounded.responseBody.sha256).toBe(require('crypto').createHash('sha256').update(source).digest('hex'));
  });

  it('does not mark a field exactly at its limit', () => {
    expect(boundStoredDocument({ responseBody: '12345' }, { fieldLimit: 5, documentBudget: 100 }).responseBody).toBe('12345');
  });

  it('reads the stored field limit override from the environment', () => {
    const previous = process.env.LOG_BODY_FIELD_LIMIT_BYTES;
    process.env.LOG_BODY_FIELD_LIMIT_BYTES = '12';
    try {
      expect(boundStoredDocument({ responseBody: 'x'.repeat(13) }).responseBody.truncated).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.LOG_BODY_FIELD_LIMIT_BYTES;
      else process.env.LOG_BODY_FIELD_LIMIT_BYTES = previous;
    }
  });

  it('caps huge arrays and shares the document body budget across fields', () => {
    const bounded = boundStoredDocument({ requestPayload: Array.from({ length: 5000 }, (_, i) => ({ value: i })), responseBody: 'R'.repeat(40) }, { fieldLimit: 1000, documentBudget: 150 });
    expect(bounded.requestPayload.truncated).toBe(true);
    expect(bounded.responseBody.truncated).toBe(true);
    expect(bounded.requestPayload.originalBytes).toBeGreaterThan(1000);
  });

  it('keeps trace and step structures while bounding bodies inside them', () => {
    const body = 'payload!'.repeat(40000);
    const bounded = boundStoredDocument({ executionTrace: { attempts: [{ steps: [{ requestBody: body }] }] } });
    expect(Array.isArray(bounded.executionTrace.attempts)).toBe(true);
    expect(Array.isArray(bounded.executionTrace.attempts[0].steps)).toBe(true);
    expect(bounded.executionTrace.attempts[0].steps[0].requestBody.truncated).toBe(true);
  });

  it('drops the largest optional field and records the safety-net flag', () => {
    const bounded = boundStoredDocument({ orgId: 7, metadata: 'x'.repeat(20000) }, { documentLimit: 1000 });
    expect(bounded.metadata).toBeUndefined();
    expect(bounded.logTruncation.optionalFieldsDropped).toEqual(['metadata']);
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(1000);
  });
});

describe('BSON values survive bounding', () => {
  const { ObjectId, Decimal128, Long } = require('mongodb');
  const { boundStoredDocument } = require('../../src/utils/bounded-body');

  it('keeps ObjectId, Decimal128, Long, Date and Buffer values intact', () => {
    const id = new ObjectId();
    const doc = { integrationConfigId: id, price: Decimal128.fromString('1.50'), big: Long.fromNumber(2 ** 40), at: new Date('2026-11-29T00:00:00Z'), raw: Buffer.from('ab'), nested: { ref: id }, requestBody: 'x' };
    const out = boundStoredDocument(doc);
    expect(out.integrationConfigId).toBe(id);
    expect(out.integrationConfigId.toString()).toBe(id.toString());
    expect(out.price).toBe(doc.price);
    expect(out.big).toBe(doc.big);
    expect(out.at.getTime()).toBe(doc.at.getTime());
    expect(Buffer.isBuffer(out.raw)).toBe(true);
    expect(out.nested.ref).toBe(id);
  });
});
