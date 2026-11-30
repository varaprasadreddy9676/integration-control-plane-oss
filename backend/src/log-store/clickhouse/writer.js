'use strict';

const DEFAULTS = { batchSize: 200, flushIntervalMs: 2000, maxPending: 5000, maxInsertBytes: 8 * 1024 * 1024 };

function createDeliveryLogWriter({ client, table = 'delivery_logs', batchSize = DEFAULTS.batchSize, flushIntervalMs = DEFAULTS.flushIntervalMs, maxPending = DEFAULTS.maxPending, maxInsertBytes = DEFAULTS.maxInsertBytes, onEvent = null, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  if (!client) throw new Error('A ClickHouse client is required');
  let queue = []; let flushing = null; let timer = null;
  const stats = { queued: 0, written: 0, failed: 0, dropped: 0, lastError: null };
  const emit = (event, detail) => { try { if (onEvent) onEvent(event, detail || {}); } catch (_e) {} };
  const schedule = () => { if (!timer) { timer = setIntervalFn(() => { void flush(); }, flushIntervalMs); if (timer && timer.unref) timer.unref(); } };
  async function writeBatch(rows, targetTable = table) {
    let written = 0;
    // Groups of at most batchSize rows AND at most maxInsertBytes of text, so one insert can never hold hundreds of megabytes.
    const groups = [];
    let current = []; let bytes = 0;
    for (const row of rows) {
      const size = JSON.stringify(row).length;
      if (current.length && (current.length >= batchSize || bytes + size > maxInsertBytes)) { groups.push(current); current = []; bytes = 0; }
      current.push(row); bytes += size;
    }
    if (current.length) groups.push(current);
    for (const batch of groups) {
      try { await client.insert(targetTable, batch); written += batch.length; stats.written += batch.length; emit('written', { rows: batch.length }); }
      catch (error) { stats.failed += 1; stats.lastError = error.message; emit('failed', { rows: batch.length, error: error.message }); throw error; }
    }
    return written;
  }
  async function flush() {
    if (flushing) return flushing;
    if (!queue.length) return { written: 0, failed: 0 };
    const batch = queue.slice(0, batchSize);
    flushing = (async () => {
      try { await client.insert(table, batch); queue = queue.slice(batch.length); stats.written += batch.length; emit('written', { rows: batch.length, pending: queue.length }); return { written: batch.length, failed: 0 }; }
      catch (error) { stats.failed += 1; stats.lastError = error.message; emit('failed', { rows: batch.length, pending: queue.length, error: error.message }); return { written: 0, failed: batch.length }; }
      finally { flushing = null; }
    })();
    return flushing;
  }
  return {
    append(row) {
      if (queue.length >= maxPending) { stats.dropped += 1; emit('dropped', { pending: queue.length }); return false; }
      queue.push(row); stats.queued += 1; emit('queued', { pending: queue.length });
      if (queue.length >= batchSize) void flush(); else schedule();
      return true;
    },
    flush,
    writeBatch,
    async drain() { while (queue.length) { const before = queue.length; await flush(); if (before === queue.length) break; } return { pending: queue.length, ...stats }; },
    async stop() { if (timer) clearIntervalFn(timer); timer = null; await this.drain(); },
    pending: () => queue.length,
    stats: () => ({ ...stats }),
    async status() { return { ...stats, queued: queue.length }; },
  };
}

module.exports = { createDeliveryLogWriter, DEFAULTS };
