'use strict';

const { describeLive, createEnvironment } = require('./helpers/clickhouse-live');
const { createClickHouseStore } = require('../../src/log-store/store');

describeLive('ClickHouse query parameter safety', () => {
  let env;
  beforeAll(async () => { env = await createEnvironment('ch_inject'); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);

  it('returns no rows for quote and SQL-looking identifiers', async () => {
    const store = createClickHouseStore({ client: env.client, table: env.table });
    await expect(store.trace("x' OR 1=1 --", 1)).resolves.toBeNull();
    await expect(store.trace("'", 1)).resolves.toBeNull();
    await expect(env.client.query(`SELECT count() AS rows FROM ${env.table} FORMAT JSONEachRow`)).resolves.toEqual([{ rows: '0' }]);
  }, 30000);
});
