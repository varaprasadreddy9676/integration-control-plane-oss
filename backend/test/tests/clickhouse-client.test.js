'use strict';

/**
 * The ClickHouse HTTP client: what it sends, and what it does with the answer.
 * The transport is injected, so the requests are assertable without a server.
 */

const { createClickHouseClient, ClickHouseError } = require('../../src/log-store/clickhouse/client');

const recorder = (response = { status: 200, body: '' }) => {
  const calls = [];
  const request = async (call) => {
    calls.push(call);
    if (typeof response === 'function') return response(call);
    return response;
  };
  return { request, calls };
};

describe('createClickHouseClient', () => {
  it('refuses to exist without a URL', () => {
    expect(() => createClickHouseClient({ url: '' })).toThrow(/URL is required/);
  });

  it('refuses credentials embedded in the ClickHouse URL', async () => {
    const { request } = recorder();
    const client = createClickHouseClient({ url: 'http://user:password@ch:8123', request });
    await expect(client.command('SELECT 1')).rejects.toThrow(/must not contain credentials/);
  });

  it('runs DDL against the configured database as a POST', async () => {
    const { request, calls } = recorder();
    const client = createClickHouseClient({ url: 'http://ch:8123', database: 'gw', user: 'u', password: 'p', request });

    await client.command('CREATE TABLE x (a UInt8) ENGINE = Memory');

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toContain('CREATE TABLE x');
    const url = new URL(calls[0].url);
    expect(url.origin).toBe('http://ch:8123');
    expect(url.searchParams.get('database')).toBe('gw');
    expect(url.searchParams.has('user')).toBe(false);
    expect(url.searchParams.has('password')).toBe(false);
    expect(calls[0].headers['X-ClickHouse-User']).toBe('u');
    expect(calls[0].headers['X-ClickHouse-Key']).toBe('p');
  });

  it('reads JSONEachRow rows as objects', async () => {
    const { request } = recorder({ status: 200, body: '{"a":1}\n{"a":2}\n' });
    const client = createClickHouseClient({ url: 'http://ch:8123', request });

    await expect(client.query('SELECT a FROM t')).resolves.toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('inserts rows as one JSONEachRow body and reports how many', async () => {
    const { request, calls } = recorder();
    const client = createClickHouseClient({ url: 'http://ch:8123', request });

    const written = await client.insert('delivery_logs', [{ id: 'a' }, { id: 'b' }]);

    expect(written).toBe(2);
    expect(calls[0].body).toContain('INSERT INTO delivery_logs FORMAT JSONEachRow');
    expect(calls[0].body.split('\n').slice(1)).toEqual(['{"id":"a"}', '{"id":"b"}']);
    expect(new URL(calls[0].url).searchParams.get('date_time_input_format')).toBe('best_effort');
  });

  it('sends hostile identifiers as HTTP query parameters and leaves SQL unchanged', async () => {
    const { request, calls } = recorder({ status: 200, body: '' });
    const client = createClickHouseClient({ url: 'http://ch:8123', request });
    const hostile = "x' OR 1=1 --";

    await client.query('SELECT id FROM delivery_logs WHERE id = {id:String}', { id: hostile });

    expect(calls[0].body).toBe('SELECT id FROM delivery_logs WHERE id = {id:String}');
    expect(new URL(calls[0].url).searchParams.get('param_id')).toBe(hostile);
    expect(calls[0].body).not.toContain(hostile);
  });

  it('does not call the server for an empty batch', async () => {
    const { request, calls } = recorder();
    const client = createClickHouseClient({ url: 'http://ch:8123', request });

    await expect(client.insert('delivery_logs', [])).resolves.toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('turns a non-2xx answer into a typed error', async () => {
    const { request } = recorder({ status: 500, body: 'Code: 60. Table not found' });
    const client = createClickHouseClient({ url: 'http://ch:8123', request });

    await expect(client.query('SELECT 1')).rejects.toBeInstanceOf(ClickHouseError);
    await expect(client.query('SELECT 1')).rejects.toMatchObject({ status: 500, code: 'HTTP_500' });
  });

  it('answers ping true only when the server answers', async () => {
    const ok = createClickHouseClient({ url: 'http://ch:8123', request: recorder().request });
    const down = createClickHouseClient({
      url: 'http://ch:8123',
      request: async () => {
        throw new Error('ECONNREFUSED');
      },
    });

    await expect(ok.ping()).resolves.toBe(true);
    await expect(down.ping()).resolves.toBe(false);
  });
});
