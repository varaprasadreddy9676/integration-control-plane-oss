/**
 * Appointment reminders end to end, against a real MongoDB and a fake provider.
 *
 * Book, reschedule and cancel events go through the real event handler and the real
 * scheduler sends what is still due. The script then checks which appointments the
 * provider was asked to remind, and with which date and time.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:27999/?replicaSet=rs0 MONGODB_DATABASE=reminder_verify \
 *     node test/scripts/verify-appointment-reminders.js
 *
 * The database is dropped first, so its name must end in "_verify".
 */
'use strict';

const http = require('http');
const config = require('../../src/config');
const mongodb = require('../../src/mongodb');
const data = require('../../src/data');
const { createEventHandler } = require('../../src/processor/event-handler');
const { startSchedulerWorker } = require('../../src/processor/scheduler-worker');

const ORG = 901;
const CONFIRM = 'APPOINTMENT_CONFIRMATION';
const MOVE = 'APPOINTMENT_RESCHEDULED';
const CANCEL = 'APPOINTMENT_CANCELLATION';
// Reminders are one hour before the appointment; these appointments make them due this soon.
const DUE_IN_SECONDS = 12;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sent = [];

function startProvider() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      sent.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // A provider whose acceptance flag is nested, so the route's response rule has to read it.
      res.end(JSON.stringify({ msg: 'message sent', response: { status: true } }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function route(name, eventType, targetUrl) {
  return {
    orgId: ORG, orgUnitRid: ORG, name, type: eventType, eventType, direction: 'OUTBOUND', scope: 'INCLUDE_CHILDREN',
    targetUrl, httpMethod: 'POST', outgoingAuthType: 'NONE', isActive: true, timeoutMs: 5000, retryCount: 2,
    deliveryMode: 'DELAYED', resourceType: 'APPOINTMENT',
    subjectExtraction: { mode: 'PATHS', paths: { apptRID: ['appt.apptRID', 'apptRID'] } },
    // The route's script decides when to send: here, one hour before the appointment.
    schedulingConfig: {
      script: "return new Date(event.appt.apptDate + 'T' + event.appt.apptTime + '+05:30').getTime() - 3600000;",
      timezone: 'Asia/Kolkata',
    },
    metadata: {
      appointmentReminder: {
        hoursBefore: 1, appointmentIdKey: 'apptRID',
        startAt: { datePath: 'appt.apptDate', timePath: 'appt.apptTime' }, timezone: '+05:30',
      },
    },
    transformationMode: 'SCRIPT',
    transformation: { mode: 'SCRIPT', script: 'return { id: payload.appt.apptRID, date: payload.appt.apptDate, time: payload.appt.apptTime };' },
    responseRules: [{ status: [200], bodyPath: 'response.status', equals: true, outcome: 'SUCCESS' }],
    lifecycleRules: [
      { eventTypes: [CANCEL], action: 'CANCEL_PENDING', matchKeys: ['apptRID'], ruleMode: 'SIMPLE' },
      { eventTypes: [MOVE], action: 'RESCHEDULE_PENDING', matchKeys: ['apptRID'], ruleMode: 'SIMPLE' },
    ],
    createdAt: new Date(), updatedAt: new Date(),
  };
}

/** A local appointment time (+05:30) whose one-hour reminder falls due `seconds` from now. */
function appointmentAt(seconds) {
  const local = new Date(Date.now() + 3600_000 + seconds * 1000 + 19800_000).toISOString();
  return { apptDate: local.slice(0, 10), apptTime: local.slice(11, 19) };
}

let queueId = 1000;
const queued = () => ++queueId;

async function deliver(handle, type, appt, { id = queued() } = {}) {
  let nacked = false;
  await handle(
    { id, eventId: `mysql-${ORG}-${type}-${id}`, source: 'mysql', orgId: ORG, event_type: type, payload: { type, appt } },
    { ack: async () => {}, nack: async () => { nacked = true; } },
  );
  return { nacked };
}

const booking = (apptRID, seconds = DUE_IN_SECONDS) => ({ apptRID, ...appointmentAt(seconds) });
/** A reschedule as the source sends it: the new appointment, carrying what it was before. */
const movedTo = (previous, apptRID, seconds) => ({
  apptRID, ...appointmentAt(seconds),
  previousValues: { apptRID: previous.apptRID, apptDate: previous.apptDate, apptTime: previous.apptTime },
});

const results = [];
/** Exactly these (id, time) reminders may have reached the provider for the scenario's appointments. */
function expectSent(label, ids, wanted) {
  const got = sent.filter((m) => ids.includes(m.id)).map((m) => `${m.id}@${m.time}`).sort();
  const want = wanted.map((a) => `${a.apptRID}@${a.apptTime}`).sort();
  results.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
}

async function main() {
  if (!String(config.mongodb.database || '').endsWith('_verify')) {
    throw new Error('MONGODB_DATABASE must end in "_verify": this script drops it');
  }
  const db = await mongodb.getDbSafe();
  await db.dropDatabase();
  await data.initDataLayer();

  const server = await startProvider();
  const url = `http://127.0.0.1:${server.address().port}/send`;
  // The fake provider is on this machine, so the organisation allows that one address.
  await db.collection('organizations').insertOne({ orgId: ORG, internalNetworkAllowlist: ['127.0.0.1'] });
  const configs = db.collection('integration_configs');
  // One route, on the booking event. Its reschedule rule is what brings reschedule events to it too.
  await configs.insertOne(route('reminder', CONFIRM, url));

  const handle = createEventHandler('mysql');
  const checks = [];

  // 1. Booked and left alone.
  const a = booking('101');
  await deliver(handle, CONFIRM, a);
  checks.push(() => expectSent('booked: one reminder', ['101'], [a]));

  // 2. Booked then cancelled.
  const b = booking('102');
  await deliver(handle, CONFIRM, b);
  await deliver(handle, CANCEL, b);
  checks.push(() => expectSent('cancelled: nothing', ['102'], []));

  // 3. Booked then rescheduled to a new appointment number.
  const c = booking('103');
  await deliver(handle, CONFIRM, c);
  const c2 = movedTo(c, '203', DUE_IN_SECONDS + 2);
  await deliver(handle, MOVE, c2);
  checks.push(() => expectSent('rescheduled: only the new time', ['103', '203'], [c2]));

  // 4. Booked, rescheduled, then cancelled.
  const d = booking('104');
  await deliver(handle, CONFIRM, d);
  const d2 = movedTo(d, '204', DUE_IN_SECONDS + 2);
  await deliver(handle, MOVE, d2);
  await deliver(handle, CANCEL, d2);
  checks.push(() => expectSent('rescheduled then cancelled: nothing', ['104', '204'], []));

  // 4b. The same, with a cancellation that says nothing about the earlier appointment (the usual shape).
  const m = booking('113');
  await deliver(handle, CONFIRM, m);
  const m2 = movedTo(m, '213', DUE_IN_SECONDS + 2);
  await deliver(handle, MOVE, m2);
  const { previousValues: _earlier, ...plain } = m2;
  await deliver(handle, CANCEL, plain);
  checks.push(() => expectSent('rescheduled then cancelled, plain cancel: nothing', ['113', '213'], []));

  // 5. Rescheduled twice.
  const e = booking('105');
  await deliver(handle, CONFIRM, e);
  const e2 = movedTo(e, '205', DUE_IN_SECONDS + 2);
  await deliver(handle, MOVE, e2);
  const e3 = movedTo(e2, '305', DUE_IN_SECONDS + 4);
  await deliver(handle, MOVE, e3);
  checks.push(() => expectSent('rescheduled twice: only the last', ['105', '205', '305'], [e3]));

  // 6. Same appointment number, new time.
  const f = booking('106');
  await deliver(handle, CONFIRM, f);
  const f2 = movedTo(f, '106', DUE_IN_SECONDS + 3);
  await deliver(handle, MOVE, f2);
  checks.push(() => expectSent('time changed: only the new time', ['106'], [f2]));

  // 7. The cancellation is processed before the older booking event.
  const g = booking('107');
  const bookedId = queued();
  await deliver(handle, CANCEL, g);
  await deliver(handle, CONFIRM, g, { id: bookedId });
  checks.push(() => expectSent('cancel handled first: nothing', ['107'], []));

  // 8. The same booking arrives twice.
  const h = booking('108');
  const sameId = queued();
  await deliver(handle, CONFIRM, h, { id: sameId });
  await deliver(handle, CONFIRM, h, { id: sameId });
  await deliver(handle, CONFIRM, h);
  checks.push(() => expectSent('duplicate booking: one reminder', ['108'], [h]));

  // 9. Booked too late for the reminder time.
  const i = booking('109', -600);
  await deliver(handle, CONFIRM, i);
  checks.push(() => expectSent('booked too late: nothing', ['109'], []));

  // 10. Rescheduled to a time too close for a reminder: the old one must still go.
  const j = booking('110');
  await deliver(handle, CONFIRM, j);
  await deliver(handle, MOVE, movedTo(j, '210', -600));
  checks.push(() => expectSent('moved too close: nothing', ['110', '210'], []));

  // 11. Cancelling fails once: the source event must come back, not be dropped.
  const k = booking('111');
  await deliver(handle, CONFIRM, k);
  const invalidate = data.invalidateAppointmentReminder;
  data.invalidateAppointmentReminder = async () => { throw new Error('database unavailable'); };
  const cancelId = queued();
  const first = await deliver(handle, CANCEL, k, { id: cancelId });
  data.invalidateAppointmentReminder = invalidate;
  await deliver(handle, CANCEL, k, { id: cancelId });
  results.push({ label: 'failed cancel is asked for again', ok: first.nacked, got: [`nacked=${first.nacked}`], want: ['nacked=true'] });
  checks.push(() => expectSent('cancel retried: nothing', ['111'], []));

  // 12. Cancelled while the route is switched off, then switched on again before the reminder is due.
  const l = booking('112');
  await deliver(handle, CONFIRM, l);
  await configs.updateMany({ orgId: ORG }, { $set: { isActive: false } });
  await deliver(handle, CANCEL, l);
  await configs.updateMany({ orgId: ORG }, { $set: { isActive: true } });
  checks.push(() => expectSent('cancelled while switched off: nothing', ['112'], []));

  // The scheduler starts only now, as after a restart: everything above must have been stored.
  const stop = startSchedulerWorker();
  await sleep((DUE_IN_SECONDS + 15) * 1000);
  checks.forEach((check) => check());

  const accepted = await db.collection('scheduled_integrations').countDocuments({ orgId: ORG, status: 'SENT' });
  results.push({ label: 'provider acceptance is recorded as sent', ok: accepted === sent.length, got: [`sent=${accepted}`], want: [`sent=${sent.length}`] });

  // 13. Cancelled after its reminder went out: the history must still say it was sent.
  await deliver(handle, CANCEL, a);
  const kept = await db.collection('scheduled_integrations').findOne({ orgId: ORG, reminderAppointmentId: '101' });
  results.push({ label: 'a sent reminder stays sent after a later cancellation', ok: kept.status === 'SENT', got: [kept.status], want: ['SENT'] });

  await stop();
  server.close();
  for (const r of results) {
    process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.label}${r.ok ? '' : `  got ${JSON.stringify(r.got)} want ${JSON.stringify(r.want)}`}\n`);
  }
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(`${results.length - failed}/${results.length} passed\n`);
  await mongodb.closeDb?.();
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(2);
});
