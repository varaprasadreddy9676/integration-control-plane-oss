'use strict';

const LOG_COLUMNS = `
  org_id UInt64, id String, trace_id String, integration_id String, integration_name String,
  event_type String, message_id String, client_ip String, searchable_text String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  direction LowCardinality(String), trigger_type LowCardinality(String), status LowCardinality(String),
  response_status Nullable(UInt16), duration_ms Nullable(UInt32), response_time_ms Nullable(UInt32), attempt_count UInt16, should_retry UInt8,
  error_code String, error_message String, error_category LowCardinality(String), target_url String, http_method String,
  started_at DateTime64(3, 'UTC'), created_at DateTime64(3, 'UTC'), updated_at DateTime64(3, 'UTC'), version UInt64,
  request String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  response String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  original_payload String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  request_payload String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  steps String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  stage_projection String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  stage_summary String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  follow_up String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  scheduling String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  scheduled_for DateTime64(3, 'UTC'), scheduled_at DateTime64(3, 'UTC'),
  schedule_cancelled_at DateTime64(3, 'UTC'), schedule_moved_at DateTime64(3, 'UTC'), schedule_reason String,
  redaction String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  correlation_id String, trace_parent String, org_unit String, event_id String,
  retry_attempts String TTL toDateTime(created_at) + INTERVAL 30 DAY,
  metadata String TTL toDateTime(created_at) + INTERVAL 30 DAY`;

const TABLE_DEFINITIONS = { delivery_logs: LOG_COLUMNS };
const ATTEMPT_COLUMNS = `org_id UInt64, log_id String, attempt_number UInt16, id String, attempted_at DateTime64(3, 'UTC'), version UInt64, document String TTL toDateTime(attempted_at) + INTERVAL 30 DAY`;

function buildDatabaseSql(database) { return `CREATE DATABASE IF NOT EXISTS ${database}`; }
function buildCreateTableSql(database, table = 'delivery_logs') {
  return `CREATE TABLE IF NOT EXISTS ${database}.${table} (${LOG_COLUMNS}) ENGINE = ReplacingMergeTree(version) PARTITION BY toYYYYMM(created_at) ORDER BY (org_id, created_at, id) TTL toDateTime(created_at) + INTERVAL 13 MONTH DELETE`;
}
function buildEnsureSchemaSql(database, table = 'delivery_logs') {
  return [buildDatabaseSql(database), buildCreateTableSql(database, table), `CREATE TABLE IF NOT EXISTS ${database}.delivery_attempts (${ATTEMPT_COLUMNS}) ENGINE = ReplacingMergeTree(version) PARTITION BY toYYYYMM(attempted_at) ORDER BY (org_id, log_id, attempt_number, id) TTL toDateTime(attempted_at) + INTERVAL 13 MONTH DELETE`];
}

async function ensureVersionedSchema(client, database, table = 'delivery_logs') {
  await client.command(buildDatabaseSql(database), { database: null });
  const tables = await client.query('SELECT name, engine FROM system.tables WHERE database = {db:String} AND name = {table:String}', { db: database, table });
  if (!tables.length) await client.command(buildCreateTableSql(database, table));
  else {
    const cols = await client.query('SELECT name FROM system.columns WHERE database = {db:String} AND table = {table:String}', { db: database, table });
    const names = new Set(cols.map((column) => column.name));
    const required = ['version', 'updated_at', 'started_at', 'stage_projection', 'retry_attempts', 'error_code', 'target_url', 'http_method', 'scheduling', 'response_time_ms', 'message_id', 'client_ip', 'searchable_text'];
    if (tables[0].engine !== 'ReplacingMergeTree' || required.some((name) => !names.has(name))) {
      const next = `${table}_v2`; const legacy = `${table}_legacy`;
      const existing = await client.query('SELECT name FROM system.tables WHERE database = {db:String} AND name = {table:String}', { db: database, table: next });
      if (existing.length) await client.command(`DROP TABLE ${database}.${next}`);
      await client.command(buildCreateTableSql(database, next));
      const old = new Set(cols.map((column) => column.name));
      const target = ['org_id','id','trace_id','integration_id','integration_name','event_type','message_id','client_ip','searchable_text','direction','trigger_type','status','response_status','duration_ms','response_time_ms','attempt_count','should_retry','error_code','error_message','error_category','target_url','http_method','started_at','created_at','updated_at','version','request','response','original_payload','request_payload','steps','stage_projection','stage_summary','follow_up','scheduling','scheduled_for','scheduled_at','schedule_cancelled_at','schedule_moved_at','schedule_reason','redaction','correlation_id','trace_parent','org_unit','event_id','retry_attempts','metadata'];
      const expressions = target.map((column) => {
        if (old.has(column)) return column;
        if (column === 'version') return 'toUnixTimestamp64Milli(created_at)';
        if (column === 'updated_at') return old.has('created_at') ? 'created_at' : "toDateTime64('1970-01-01 00:00:00', 3, 'UTC')";
        if (column === 'started_at') return old.has('created_at') ? 'created_at' : "toDateTime64('1970-01-01 00:00:00', 3, 'UTC')";
        if (['response_status','duration_ms','response_time_ms'].includes(column)) return 'NULL';
        if (['attempt_count'].includes(column)) return '1';
        if (column === 'should_retry') return '0';
        if (['scheduled_for','scheduled_at','schedule_cancelled_at','schedule_moved_at'].includes(column)) return "toDateTime64('1970-01-01 00:00:00', 3, 'UTC')";
        if (['request','response','original_payload','request_payload','steps','stage_projection','stage_summary','follow_up','scheduling','redaction','retry_attempts','metadata'].includes(column)) return column === 'steps' || column === 'stage_projection' || column === 'retry_attempts' ? "'[]'" : (column === 'metadata' || column === 'stage_summary' ? "'{}'" : "'null'");
        return "''";
      });
      // created_at is the immutable ordering timestamp; legacy rows carry it.
      if (!old.has('created_at')) throw new Error('Cannot migrate ClickHouse log table without created_at');
      await client.command(`INSERT INTO ${database}.${next} (${target.join(',')}) SELECT ${expressions.join(',')} FROM ${database}.${table}`);
      const legacyRows = await client.query('SELECT name FROM system.tables WHERE database = {db:String} AND name = {table:String}', { db: database, table: legacy });
      if (legacyRows.length) throw new Error(`Legacy table ${legacy} already exists; inspect before retrying migration`);
      await client.command(`EXCHANGE TABLES ${database}.${table} AND ${database}.${next}`);
      await client.command(`RENAME TABLE ${database}.${next} TO ${database}.${legacy}`);
    }
  }
  await client.command(buildEnsureSchemaSql(database, table)[2]);
}

module.exports = { buildEnsureSchemaSql, buildDatabaseSql, buildCreateTableSql, TABLE_DEFINITIONS, ATTEMPT_COLUMNS, ensureVersionedSchema };
