'use strict';

const { logDocumentToRow, attemptDocumentToRow } = require('./mapping');

// A row ClickHouse refuses (HTTP 4xx other than "slow down") will be refused every time; retrying it forever would starve everything behind it.
const isRejection = (error) => Boolean(error && Number.isFinite(Number(error.status)) && Number(error.status) >= 400 && Number(error.status) < 500 && ![408, 425, 429].includes(Number(error.status)));
const isResumeError = (error) => Boolean(error && ([260, 286, 280, 136].includes(error.code) || /resume token|oplog.*rollover|history lost/i.test(error.message || '')));
const isOversizeEventError = (error) => Boolean(error && (/exceeds maximum|BSONObjectTooLarge|BSON object too large|document too large/i.test(error.message || '') || error.code === 10334));

/**
 * The copy bookmark after a batch: the newest log the batch copied, and never earlier than the bookmark already saved.
 * An update to an old log (or a batch whose last change is not its newest log) must not move it back, or rows
 * already copied would count as waiting and the reported copy lag would never settle.
 */
function forwardWatermark(cp, changed) {
  let best = null;
  for (const { doc } of changed) {
    const at = new Date(doc.updatedAt || doc.attemptedAt || doc.createdAt || 0);
    if (!best || at > best.watermark) best = { watermark: at, watermarkId: doc._id };
  }
  if (!best) return null;
  if (cp && cp.watermark && new Date(cp.watermark) >= best.watermark) return null;
  return best;
}

function createLogShipper(options = {}) {
  const dbHandle = () => options.getDb ? options.getDb() : (options.db || require('../mongodb').getDb());
  const writer = options.writer;
  const client = options.client;
  const batchSize = Math.max(1, Number(options.batchSize) || 200);
  const pollIntervalMs = Math.max(250, Number(options.pollIntervalMs) || 2000);
  const leaseMs = Math.max(5000, Number(options.leaseMs) || 15000);
  const owner = options.owner || `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const modeOption = options.mode || 'auto';
  const log = options.log || (() => {});
  const now = options.now || (() => new Date());
  const leaseCollection = () => dbHandle().collection('log_store_lease');
  const checkpointCollection = () => dbHandle().collection('log_store_checkpoint');
  const stats = { queued: 0, written: 0, failed: 0, skipped: 0, oversizedEvents: 0, lagSeconds: null, mode: modeOption, leaseOwner: null, lastError: null };
  let stopped = false;
  let running = false;
  const sleepers = new Set();
  const queuedVersions = new Set();
  /** A wait that stop() can cut short, so shutting down never waits out a backoff. */
  const sleep = (ms) => new Promise((resolve) => {
    const entry = { resolve: null, timer: null };
    entry.resolve = () => { clearTimeout(entry.timer); sleepers.delete(entry); resolve(); };
    entry.timer = setTimeout(entry.resolve, ms);
    sleepers.add(entry);
  });
  const wakeSleepers = () => { for (const entry of Array.from(sleepers)) entry.resolve(); };
  let renewal = null;
  let lagTimer = null;
  let streamHandles = [];
  let backoffMs = pollIntervalMs;

  async function acquireLease() {
    let result;
    try {
        result = await leaseCollection().findOneAndUpdate(
        { _id: 'execution_logs', $or: [{ lockedUntil: { $lte: now() } }, { owner }] },
        { $set: { owner, lockedUntil: new Date(now().getTime() + leaseMs) } },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (error) { if (error.code === 11000) return false; throw error; }
    const doc = result && (result.value || result);
    if (!doc || doc.owner !== owner) return false;
    stats.leaseOwner = owner;
    return true;
  }

  async function renewLease() {
    const result = await leaseCollection().updateOne({ _id: 'execution_logs', owner }, { $set: { lockedUntil: new Date(now().getTime() + leaseMs) } });
    if (!result.matchedCount) {
      stats.leaseOwner = null; stopped = true;
      // Someone else leads now: stop reading at once so nothing more is written from here.
      await Promise.all(streamHandles.map((stream) => stream.close().catch(() => {})));
      wakeSleepers();
    }
  }

  async function releaseLease() {
    clearInterval(renewal); renewal = null;
    await leaseCollection().updateOne({ _id: 'execution_logs', owner }, { $set: { lockedUntil: new Date(0) }, $unset: { owner: '' } }).catch(() => {});
    stats.leaseOwner = null;
  }

  /** Write rows; a refused row is skipped (and counted) instead of blocking the stream, anything else is retried by the caller. */
  async function writeRows(name, mapped) {
    if (!mapped.length) return;
    const target = name === 'execution_logs' ? (options.table || 'delivery_logs') : 'delivery_attempts';
    try {
      if (writer && typeof writer.writeBatch === 'function') await writer.writeBatch(mapped, target);
      else await client.insert(target, mapped);
      stats.written += mapped.length;
    } catch (error) {
      if (!isRejection(error)) throw error;
      if (mapped.length === 1) {
        stats.skipped += 1;
        log('warn', 'ClickHouse log shipper skipped a document ClickHouse refused', { collection: name, id: mapped[0].id, error: error.message });
        return;
      }
      const middle = Math.floor(mapped.length / 2);
      await writeRows(name, mapped.slice(0, middle));
      await writeRows(name, mapped.slice(middle));
    }
  }

  /** Rows built from documents; a document the mapper cannot handle is skipped, not allowed to stop the stream. */
  function mapDocs(name, entries) {
    const rows = [];
    for (const { doc, event } of entries) {
      try {
        rows.push(name === 'execution_logs' ? logDocumentToRow(doc, event) : attemptDocumentToRow(doc, event));
      } catch (error) {
        stats.skipped += 1;
        log('warn', 'ClickHouse log shipper could not map a document', { collection: name, id: String(doc && doc._id), error: error.message });
      }
    }
    return rows;
  }

  async function checkpoint(name) { return checkpointCollection().findOne({ _id: name }); }
  async function saveCheckpoint(name, update) { await checkpointCollection().updateOne({ _id: name }, { $set: { ...update, savedAt: now() } }, { upsert: true }); }
  async function currentOperationTime() {
    const db = dbHandle();
    try {
      const hello = await db.command({ hello: 1 });
      return hello.operationTime || null;
    } catch (_error) {
      try {
        const hello = await db.admin().command({ hello: 1 });
        return hello.operationTime || null;
      } catch (_ignored) { return null; }
    }
  }
  async function sendRows(name, docs, event) {
    if (!docs.length) return;
    const mapped = mapDocs(name, docs.map((doc) => ({ doc, event })));
    const keys = docs.map((doc) => `${name}:${String(doc._id)}:${new Date(doc.updatedAt || doc.attemptedAt || doc.createdAt || 0).getTime()}`);
    keys.forEach((key) => { if (!queuedVersions.has(key)) { queuedVersions.add(key); stats.queued += 1; } });
    await writeRows(name, mapped);
    keys.forEach((key) => queuedVersions.delete(key));
  }

  /** One write for a gathered group of change events (each keeps its own version). */
  async function sendChanged(name, entries) {
    const mapped = mapDocs(name, entries.map(({ event, doc }) => ({ doc, event })));
    const keys = entries.map(({ doc }) => {
      return `${name}:${String(doc._id)}:${new Date(doc.updatedAt || doc.attemptedAt || doc.createdAt || 0).getTime()}`;
    });
    keys.forEach((key) => { if (!queuedVersions.has(key)) { queuedVersions.add(key); stats.queued += 1; } });
    await writeRows(name, mapped);
    keys.forEach((key) => queuedVersions.delete(key));
  }

  async function catchUp(name, cp) {
    const collection = dbHandle().collection(name);
    const timeField = name === 'delivery_attempts' ? 'attemptedAt' : 'updatedAt';
    let filter = {};
    const sort = { [timeField]: 1, _id: 1 };
    if (cp && cp.watermark) filter = { [timeField]: { $gte: new Date(new Date(cp.watermark).getTime() - 1000) } };
    let last = cp || {};
    while (!stopped) {
      const rows = await collection.find(filter).sort(sort).limit(batchSize).toArray();
      if (!rows.length) break;
      await sendRows(name, rows);
      const doc = rows[rows.length - 1];
      last = { watermark: doc.updatedAt || doc.attemptedAt || doc.createdAt || now(), watermarkId: doc._id };
      await saveCheckpoint(name, last);
      filter = { $or: [
        { [timeField]: { $gt: last.watermark } },
        { [timeField]: last.watermark, _id: { $gt: last.watermarkId } },
      ] };
    }
    return last;
  }

  async function pollLoop(name) {
    stats.mode = 'poll';
    while (!stopped) {
      try { await catchUp(name, await checkpoint(name)); stats.lastError = null; backoffMs = pollIntervalMs; await sleep(pollIntervalMs); }
      catch (error) { stats.failed += 1; stats.lastError = error.message; log('warn', 'ClickHouse log shipper poll failed', { collection: name, error: error.message }); await sleep(backoffMs); backoffMs = Math.min(60000, backoffMs * 2); }
    }
  }

  async function streamLoop(name) {
    stats.mode = 'change-stream';
    let cp = null;
    let loaded = false;
    while (!stopped) {
      let stream;
      try {
        // Mongo's Db is tied to its client. Resolve it for every stream attempt
        // so a reconnect never reuses a collection from the closed client.
        const collection = dbHandle().collection(name);
        // Everything that can fail sits inside the try, so a failure backs off and retries instead of ending the loop.
        if (!loaded) {
          cp = await checkpoint(name);
          loaded = true;
          // Persist a starting point before consuming the first change. If the
          // first ClickHouse write fails, reopening without a checkpoint would
          // start at "now" and silently skip the event already read.
          if (!cp || (!cp.resumeToken && !cp.operationTime)) {
            const operationTime = await currentOperationTime();
            if (operationTime) {
              cp = { ...(cp || {}), operationTime };
              await saveCheckpoint(name, { operationTime });
            }
          }
        }
        const watchOptions = {};
        if (cp && cp.resumeToken) watchOptions.resumeAfter = cp.resumeToken;
        else if (cp && cp.operationTime) watchOptions.startAtOperationTime = cp.operationTime;
        stream = collection.watch([
          { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
          { $project: { _id: 1, operationType: 1, ns: 1, documentKey: 1 } },
        ], watchOptions);
        streamHandles.push(stream);
        while (!stopped) {
          const first = await stream.next();
          if (!first) continue;
          // Lost the lease while waiting: never write (or move the checkpoint) as a former leader.
          if (stopped) break;
          // Gather whatever else is already waiting, so one insert carries many
          // changes (ClickHouse wants few large inserts, not one per change).
          const events = [first];
          while (events.length < batchSize) {
            const more = await stream.tryNext();
            if (!more) break;
            events.push(more);
          }
          const last = events[events.length - 1];
          // Deletes are intentionally ignored; ClickHouse row retention is TTL based.
          const eligible = events.filter((event) => event.operationType !== 'delete' && event.documentKey && event.documentKey._id !== undefined);
          const ids = Array.from(new Set(eligible.map((event) => event.documentKey._id)));
          const documents = ids.length
            ? await collection.find({ _id: { $in: ids } }).limit(batchSize).toArray()
            : [];
          const byId = new Map(documents.map((doc) => [String(doc._id), doc]));
          const changed = eligible.map((event) => ({ event, doc: byId.get(String(event.documentKey._id)) })).filter((entry) => entry.doc);
          if (changed.length) await sendChanged(name, changed);
          if (stopped) break;
          const mark = forwardWatermark(cp, changed);
          await saveCheckpoint(name, {
            resumeToken: last._id,
            ...(last.clusterTime ? { operationTime: last.clusterTime } : {}),
            ...(mark || {}),
          });
          // Keep the watermark in memory too: a later expired token catches up from here, not from the start of time.
          cp = { ...(cp || {}), resumeToken: last._id, ...(last.clusterTime ? { operationTime: last.clusterTime } : {}), ...(mark || {}) };
          stats.lastError = null;
          backoffMs = pollIntervalMs;
        }
      } catch (error) {
        if (stopped) break;
        stats.failed += 1; stats.lastError = error.message;
        if (isOversizeEventError(error)) {
          stats.oversizedEvents += 1;
          log('warn', 'ClickHouse log shipper change event exceeded MongoDB size limits; scanning by watermark and restarting stream', {
            collection: name,
            error: error.message,
            resumeToken: cp && cp.resumeToken,
            watermark: cp && cp.watermark,
            watermarkId: cp && cp.watermarkId,
          });
          try {
            const caughtUp = await catchUp(name, cp);
            const operationTime = await currentOperationTime();
            cp = { ...(caughtUp || cp || {}), ...(operationTime ? { operationTime } : {}) };
            delete cp.resumeToken;
            await checkpointCollection().updateOne(
              { _id: name },
              { $set: { ...cp, savedAt: now() }, $unset: { resumeToken: '' } },
              { upsert: true }
            );
            backoffMs = pollIntervalMs;
            continue;
          } catch (catchError) {
            stats.lastError = catchError.message;
          }
        } else if (isResumeError(error)) {
          log('warn', 'ClickHouse log shipper resume token expired; starting catch-up scan', { collection: name, error: error.message });
          try {
            const caughtUp = await catchUp(name, cp);
            // The old token is useless: forget it in memory and in MongoDB, so the next stream starts fresh instead of failing the same way.
            cp = { ...(caughtUp || cp || {}) };
            delete cp.resumeToken;
            await checkpointCollection().updateOne({ _id: name }, { $unset: { resumeToken: '' } });
            emitGap(name, error);
            backoffMs = pollIntervalMs;
            continue;
          } catch (catchError) {
            stats.lastError = catchError.message;
          }
        } else if (/replica set|not supported|change stream/i.test(error.message || '')) {
          return pollLoop(name);
        }
        await sleep(backoffMs);
        backoffMs = Math.min(60000, backoffMs * 2);
      } finally {
        if (stream) { await stream.close().catch(() => {}); streamHandles = streamHandles.filter((item) => item !== stream); }
      }
    }
  }

  function emitGap(name, error) {
    stats.lastError = error.message;
    log('warn', 'ClickHouse log shipper performed oplog gap catch-up', { collection: name });
  }

  let standbyTimer = null;

  async function refreshLag() {
    try {
      const oldestTimes = [];
      for (const name of ['execution_logs', 'delivery_attempts']) {
        const timeField = name === 'delivery_attempts' ? 'attemptedAt' : 'updatedAt';
        const cp = await checkpoint(name);
        const filter = cp && cp.watermark ? { $or: [
          { [timeField]: { $gt: new Date(cp.watermark) } },
          ...(cp.watermarkId ? [{ [timeField]: new Date(cp.watermark), _id: { $gt: cp.watermarkId } }] : []),
        ] } : {};
        const rows = await dbHandle().collection(name).find(filter).sort({ [timeField]: 1, _id: 1 }).limit(1).toArray();
        if (rows[0]) {
          const stamp = rows[0][timeField] || rows[0].createdAt;
          if (stamp) oldestTimes.push(new Date(stamp).getTime());
        }
      }
      stats.lagSeconds = oldestTimes.length
        ? Math.max(0, Math.floor((now().getTime() - Math.min(...oldestTimes)) / 1000))
        : 0;
    } catch (_error) {
      // Keep the last measured lag when Mongo itself is unavailable.
    }
  }

  /** Take the lease and begin shipping. Returns false when another instance holds it. */
  async function begin() {
    if (!(await acquireLease())) return false;
    stopped = false;
    renewal = setInterval(() => { renewLease().catch((error) => { stats.lastError = error.message; stopped = true; }); }, Math.floor(leaseMs / 3));
    if (renewal.unref) renewal.unref();
    const names = ['execution_logs', 'delivery_attempts'];
    const mode = modeOption === 'poll' ? 'poll' : 'change-stream';
    const tasks = names.map((name) => mode === 'poll' ? pollLoop(name) : streamLoop(name));
    api.done = Promise.all(tasks)
      .catch((error) => { stats.failed += 1; stats.lastError = error.message; })
      .then(() => {
        // Lost the lease (or failed): go back to waiting so a standby can run and this one can return.
        if (!shuttingDown) watchForLease();
      });
    return true;
  }

  let shuttingDown = false;

  /** A standby keeps asking: if the active instance dies, its lease expires and this one takes over. */
  function watchForLease() {
    if (standbyTimer || shuttingDown) return;
    standbyTimer = setInterval(() => {
      if (shuttingDown) return;
      begin().then((began) => {
        if (began) { clearInterval(standbyTimer); standbyTimer = null; }
      }).catch((error) => { stats.lastError = error.message; });
    }, Math.max(1000, Math.floor(leaseMs / 2)));
    if (standbyTimer.unref) standbyTimer.unref();
  }

  async function start() {
    if (running) return api;
    running = true; shuttingDown = false;
    if (!(await begin())) watchForLease();
    lagTimer = setInterval(() => { refreshLag(); }, Math.max(1000, Math.min(5000, pollIntervalMs)));
    if (lagTimer.unref) lagTimer.unref();
    refreshLag();
    return api;
  }

  async function stop() {
    shuttingDown = true;
    if (lagTimer) { clearInterval(lagTimer); lagTimer = null; }
    if (standbyTimer) { clearInterval(standbyTimer); standbyTimer = null; }
    stopped = true;
    wakeSleepers();
    await Promise.all(streamHandles.map((stream) => stream.close().catch(() => {})));
    if (api.done) await api.done;
    if (writer && writer.flush) await writer.flush().catch(() => {});
    await releaseLease(); running = false;
  }

  const api = { start, stop, status: () => ({ ...stats }), get done() { return null; }, set done(value) { api._done = value; }, get _done() { return api.__done; }, set _done(value) { api.__done = value; } };
  Object.defineProperty(api, 'done', { get: () => api.__done, set: (value) => { api.__done = value; } });
  return api;
}

module.exports = { createLogShipper, isResumeError };
