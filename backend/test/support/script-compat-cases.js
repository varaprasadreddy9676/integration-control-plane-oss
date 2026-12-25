'use strict';

/**
 * Scripts whose results must not change when the sandbox does: the ones this repository ships
 * (templates, examples, guides) and the habits saved scripts have. script-compat.golden.json
 * holds what each gave before the sandbox was closed (secure-vm.js of release #93).
 */

const catalog = require('../../src/services/integration-templates/catalog');
const { CLEVERTAP_TEMPLATE } = require('../../src/data/seed-clevertap-template');

const event = () => ({
  patientId: 'P1',
  name: 'Asha',
  phone: '98765 43210',
  email: 'Asha@Example.org',
  total: 128.5,
  updatedAt: new Date(1700000000000),
  items: [{ sku: 'a', qty: 2 }, { sku: 'b', qty: 1 }],
  tags: ['x', 'y', 'z'],
  appt: { apptDate: '2031-04-02', apptTime: '14:00:00', patientName: 'Asha' },
  datetime: '04/02/2031 04:07 PM',
});

const shippedTransforms = {
  'template Slack': catalog.buildFromCatalog('slack-channel', {
    eventType: 'order.created', webhookUrl: 'https://hooks.slack.com/services/T0/B0/x',
  }).payload.transformation.script,
  'template HubSpot': catalog.buildFromCatalog('hubspot-contact', { eventType: 'order.created', accessToken: 'pat-test' }).payload.transformation.script,
  ...Object.fromEntries(CLEVERTAP_TEMPLATE.actions.map((action) => [
    `template ${action.name}`,
    // Without the values that depend on the clock.
    action.transformation.script
      .replaceAll('Math.floor(Date.now() / 1000)', '1700000000')
      .replaceAll('new Date().toISOString()', 'new Date(0).toISOString()'),
  ])),
  'example 02': require('../../src/examples/catalog/02-transform-payload.json').integration.transformation.script,
};
const shipped = Object.entries(shippedTransforms).map(([name, script]) => ({ name, kind: 'transform', script }));

const transform = (name, script) => ({ name, kind: 'transform', script });
const habits = [
  transform('returns the payload changed in place', 'payload.name = payload.name.toUpperCase(); payload.items.push({ sku: "c" }); delete payload.phone; return payload;'),
  transform('reorders fields', 'const n = payload.name; delete payload.name; payload.name = n; payload.items.reverse(); payload.tags.length = 1; return payload;'),
  transform('spreads and maps', 'return { ...payload, items: payload.items.map((i) => ({ ...i, total: i.qty * 2 })), n: payload.items.length, first: payload.tags[0] };'),
  transform('get() gives the same object, not a copy', 'const appt = get(payload, "appt"); appt.changed = true; return { same: appt === payload.appt, appt: payload.appt, none: get(payload, "a.b.c", "d") };'),
  transform('utilities', 'return { e: epoch("2026-04-02"), e2: epoch("04/02/2026") - new Date(2026, 1, 4).getTimezoneOffset() * 60, e3: epoch(1700000000), d: datetime("2026-04-02", "10:00:00"), dz: datetime("2026-04-02", "10:00:00", "Europe/London"), u: uppercase("a"), l: lowercase("A"), t: trim(" a "), p: formatPhone("98765 43210"), p2: formatPhone("(555) 010", "1") };'),
  transform('dates', 'const d = new Date(payload.updatedAt); d.setUTCDate(d.getUTCDate() + 1); return { iso: d.toISOString(), raw: payload.updatedAt, ms: payload.updatedAt.getTime(), made: d, is: payload.updatedAt instanceof Date, isOwn: d instanceof Date };'),
  transform('type checks on the input', 'return { arr: Array.isArray(payload.items), inst: payload.items instanceof Array, obj: payload.appt instanceof Object, ctor: payload.appt.constructor === Object, name: payload.appt.constructor.name, tag: Object.prototype.toString.call(payload.items), keys: Object.keys(payload.appt) };'),
  transform('encoding', 'return { a: encodeURIComponent("a b&c"), b: decodeURIComponent("a%20b"), c: encodeURI("https://x.y/a b"), d: decodeURI("a%20b") };'),
  transform('json round trip', 'const c = JSON.parse(JSON.stringify(payload)); c.total += 1; return c;'),
  transform('odd values', 'return { u: undefined, n: null, nan: NaN, f() { return 1; }, list: [undefined, () => 1, 3], sparse: [1, , 3], nested: { d: new Date(5) }, m: new Map([[1, 2]]), s: new Set([1]), r: /a/g, b: new Boolean(false), str: new String("x") };'),
  transform('class with toJSON', 'class Money { constructor(v) { this.v = v; } toJSON() { return `${this.v} EUR`; } } return { price: new Money(5), list: [new Money(6)] };'),
  transform('class instance and getter', 'class A { constructor() { this.x = 1; } get y() { return 2; } } return { a: new A(), g: { get z() { return 3; } }, bare: Object.assign(Object.create(null), { q: 1 }) };'),
  transform('returns a list', 'return payload.items;'),
  transform('returns text', 'return `<msg>${payload.name}</msg>`;'),
  transform('returns nothing', 'const a = 1;'),
  transform('returns null', 'return null;'),
  transform('skip with details', 'return skip("no phone", { id: payload.patientId });'),
  transform('skip shape', 'return { skip: true, reason: "x" };'),
  transform('awaits and timers', 'await new Promise((r) => setTimeout(r, 5)); let n = 0; await new Promise((r) => { const t = setInterval(() => { n += 1; if (n === 3) { clearInterval(t); r(); } }, 1); }); return { n };'),
  transform('promise helpers', 'const r = await Promise.all(payload.tags.map(async (t) => t + "!")); const s = await Promise.allSettled([Promise.reject(new Error("no")), 1]); return { r, s: s.map((x) => x.status), m: s[0].reason.message };'),
  transform('throws an error', 'throw new Error("bad amount");'),
  transform('throws text', 'throw "plain";'),
  transform('type error text', 'return payload.missing.field;'),
  transform('undefined variable', 'return nothingHere;'),
  transform('catches its own error', 'try { null.x; } catch (e) { return { caught: e instanceof TypeError, name: e.name }; }'),
  transform('hl7 round trip', 'const text = "MSH|^~\\\\&|A|B|C|D|20260101||ADT^A01|1|P|2.5\\rPID|1||42||Doe^Jane"; const m = hl7.parseMessage(text); return { m, back: hl7.buildMessage(m), esc: hl7.escapeValue("a|b") };'),
  transform('the word import in text and names', 'const o = { import: 1 }; /* import (x) */ return { a: "please import (file)", b: o.import, r: /import(er)?/.test("importer") };'),
  transform('reads context', 'return { org: context.orgId, type: context.eventType, http: typeof context.http.get, same: context.http === http, log: typeof context.log };'),
  transform('too deep', 'let o = {}; const root = o; for (let i = 0; i < 80; i += 1) { o.a = {}; o = o.a; } return root;'),
  transform('typeof the globals', 'return [typeof console.log, typeof Promise, typeof setTimeout, typeof process, typeof require, typeof Buffer, typeof URL, typeof lookup, typeof skip, typeof globalThis.payload];'),
];

const schedule = (name, script) => ({ name, kind: 'schedule', script });
const schedules = [
  schedule('delay from appointment', 'return subtractHours(parseDate("2028-04-02T10:00:00Z"), 24).getTime();'),
  schedule('delay with timezone', 'return datetime("2028-04-02", "14:00:00") * 1000;'),
  schedule('toTimestamp', 'return toTimestamp(addDays(parseDate("2028-04-02T10:00:00Z"), -1)) + toTimestamp("1970-01-01T00:00:01Z");'),
  schedule('minutes', 'return addMinutes(subtractMinutes(addHours("2028-04-02T10:00:00Z", 1), 30), 5).getTime();'),
  schedule('recurring', 'return { firstOccurrence: parseDate("2028-04-02T10:00:00Z").getTime(), intervalMs: 86400000, maxOccurrences: 3 };'),
  schedule('invalid date', 'return parseDate("nope").getTime();'),
  schedule('schedule returns text', 'return "x";'),
  schedule('throws', 'throw new Error("no slot");'),
];

const subject = (name, script) => ({ name, kind: 'subject', script });
const subjects = [
  subject('fields', 'return { id: payload.patientId, when: datetime(payload.appt.apptDate, payload.appt.apptTime), n: get(payload, "appt.patientName") };'),
  // A date made by the script has never counted as a value to match on.
  subject('a date made by the script', 'return { id: payload.patientId, made: new Date(0), given: payload.updatedAt, nested: { a: 1 }, list: ["a", "a", "b"] };'),
  subject('not an object', 'return payload.patientId;'),
];
const rules = [
  { name: 'rule true', kind: 'rule', script: 'return payload.total > 100 && eventType === "E";' },
  { name: 'rule object is true', kind: 'rule', script: 'return {};' },
  { name: 'rule nothing', kind: 'rule', script: 'payload.x = 1;' },
];

const cases = [...shipped, ...habits, ...schedules, ...subjects, ...rules];

/** Makes kinds JSON drops visible: dates and their realm, undefined, foreign objects. */
function describe(value, seen = new Set()) {
  if (value === undefined) return '«undefined»';
  if (typeof value === 'number' && !Number.isFinite(value)) return `«${value}»`;
  if (typeof value === 'function') return '«undefined»';
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '«seen»';
  const inner = new Set(seen).add(value);
  if (/^\[object (?:Boolean|String|Number)\]$/.test(Object.prototype.toString.call(value))) return value.valueOf();
  if (typeof value.toJSON === 'function' && !/Date/.test(Object.prototype.toString.call(value))) return describe(value.toJSON(''), inner);
  const tag = Object.prototype.toString.call(value);
  if (tag === '[object Date]') return `«${value instanceof Date ? 'date' : 'script date'} ${Date.prototype.toISOString.call(value)}»`;
  if (tag !== '[object Object]' && tag !== '[object Array]') return tag;
  if (Array.isArray(value)) return Array.from(value, (item) => describe(item, inner));
  // A function in the result never reached a destination: JSON leaves it out.
  return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item !== 'function').map(([key, item]) => [key, describe(item, inner)]));
}

async function runCase(item, root) {
  const payload = event();
  const run = {
    transform: () => require(`${root}/services/transformer`).applyScriptTransform(item.script, payload, { orgId: 1, eventType: 'E' }),
    schedule: () => require(`${root}/services/scheduler`).executeSchedulingScript(item.script, payload, { orgId: 1, eventType: 'E' }),
    subject: () => require(`${root}/processor/event-normalizer`).normalizeEventSubject('E', payload, { subjectExtraction: { mode: 'SCRIPT', script: item.script } }),
    rule: () => require(`${root}/services/follow-up-rule-scripts`).evaluateRuleScript(item.script, { payload, eventType: 'E', context: {} }),
  }[item.kind];
  let outcome;
  try {
    const result = await run();
    outcome = { result: describe(result), json: JSON.stringify(result) ?? null, isInput: result === payload };
  } catch (error) {
    outcome = { error: error.message };
  }
  // Later actions of the same event see what an earlier script did to the payload.
  return { ...outcome, payloadAfter: JSON.stringify(payload) };
}

module.exports = { cases, runCase };
