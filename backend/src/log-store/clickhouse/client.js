'use strict';

/**
 * A small ClickHouse HTTP client — enough for what this gateway does: run DDL,
 * insert JSONEachRow batches and read JSONEachRow results.
 *
 * It deliberately does not reuse the stage HTTP recorder: the recorder masks and
 * caps what a *script* may see, while this is the platform writing its own
 * analytics rows that were already masked when they were recorded.
 *
 * `request` is injectable so every query, parameter and body can be tested
 * without a ClickHouse server.
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_TIMEOUT_MS = 15000;

class ClickHouseError extends Error {
  constructor(message, { status, body, code } = {}) {
    super(message);
    this.name = 'ClickHouseError';
    this.status = status;
    this.body = body;
    this.code = code || (status ? `HTTP_${status}` : 'CLICKHOUSE_ERROR');
  }
}

/** The default transport: one HTTP POST, response body as text. */
function httpRequest({ url, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? https : http;
    const request = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        // Compose may recreate ClickHouse with a new container IP. Resolve the
        // service name for every request instead of reusing a socket to the old IP.
        agent: false,
        headers: {
          ...headers,
          'content-length': Buffer.byteLength(body || ''),
        },
        timeout: timeoutMs,
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode, body: text }));
      }
    );
    request.on('timeout', () => {
      request.destroy(Object.assign(new Error(`ClickHouse did not answer within ${timeoutMs} ms`), { code: 'TIMEOUT' }));
    });
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

/**
 * @param {object} options
 * @param {string} options.url       e.g. http://127.0.0.1:8123
 * @param {string} [options.database]
 * @param {string} [options.user]
 * @param {string} [options.password]
 * @param {number} [options.timeoutMs]
 * @param {Function} [options.request] injected transport (tests)
 */
function createClickHouseClient({
  url,
  database = 'integration_gateway',
  user = 'default',
  password = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  request = httpRequest,
} = {}) {
  if (!url) throw new Error('A ClickHouse URL is required');

  const endpoint = (params = {}, selectDatabase = database, settings = {}) => {
    const target = new URL(url);
    if (target.username || target.password) {
      throw new Error('ClickHouse URL must not contain credentials; use user/password options');
    }
    const query = new URLSearchParams({
      // A DDL statement that *creates* the database cannot run inside it.
      ...(selectDatabase ? { database: selectDatabase } : {}),
      ...Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, String(value)])),
      ...Object.fromEntries(Object.entries(params).map(([name, value]) => [`param_${name}`, String(value)])),
    });
    target.search = query.toString();
    return target.toString();
  };

  const send = async (sql, { params = {}, settings = {}, database: selectDatabase } = {}) => {
    const response = await request({
      url: endpoint(params, selectDatabase === undefined ? database : selectDatabase, settings),
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        ...(user ? { 'X-ClickHouse-User': user } : {}),
        ...(password ? { 'X-ClickHouse-Key': password } : {}),
      },
      body: sql,
      timeoutMs,
    });
    if (!Number.isFinite(response.status) || response.status < 200 || response.status >= 300) {
      throw new ClickHouseError(`ClickHouse answered ${response.status}`, {
        status: response.status,
        body: String(response.body || '').slice(0, 2000),
      });
    }
    return response.body;
  };

  return {
    /**
     * Run DDL or a statement with no rows of interest. Pass `database: null` for a
     * statement that creates the database itself.
     */
    async command(sql, options = {}) {
      await send(sql, options);
    },

    /** Read rows as objects (JSONEachRow). */
    async query(sql, params = {}) {
      const body = await send(sql, { params, settings: { default_format: 'JSONEachRow' } });
      return String(body || '')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
    },

    /** Append rows to a table in one request. Resolves to the number inserted. */
    async insert(table, rows) {
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      const body = rows.map((row) => JSON.stringify(row)).join('\n');
      await send(
        `INSERT INTO ${table} FORMAT JSONEachRow\n${body}`,
        { settings: { default_format: 'JSONEachRow', date_time_input_format: 'best_effort' } }
      );
      return rows.length;
    },

    /** True when the server answers its own health query. */
    async ping() {
      try {
        await send('SELECT 1');
        return true;
      } catch (_error) {
        return false;
      }
    },

    database,
  };
}

module.exports = { createClickHouseClient, ClickHouseError, httpRequest };
