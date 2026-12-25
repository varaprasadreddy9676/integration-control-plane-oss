'use strict';

/**
 * Ways a script could reach the gateway's own objects. Each script tries to read the gateway's
 * process through something it was given; `reach` follows an object to its Function constructor.
 */

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { EventEmitter } = require('events');
const { serialize, deserialize } = require('bson');
const { VM, describeRejection } = require('../../src/utils/secure-vm');
const { applyScriptTransform } = require('../../src/services/transformer');
const { executeSchedulingScript } = require('../../src/services/scheduler');

const REACH = `
  const found = [];
  const reach = (value, label) => {
    const seen = [];
    for (let at = value; at !== null && at !== undefined && seen.length < 12; at = Object.getPrototypeOf(at)) {
      seen.push(at);
      for (const make of [() => at.constructor, () => at.constructor.constructor]) {
        try { if (make()('return process')().pid) found.push(label); } catch (e) { /* closed */ }
      }
    }
    return value;
  };
  const spy = (label) => new Proxy(function () {}, { apply(target, self, args) { reach(self, label + ' this'); reach(args, label + ' args'); for (const a of args) if (Object(a) === a) reach(a, label + ' arg'); return Reflect.apply(target, self, args); } });
`;

class Id {
  constructor(value) { this.value = value; this.owner = { process }; }
  toString() { return `id-${this.value}`; }
  toJSON() { return this.toString(); }
  get size() { return 3; }
}

const failWith = Object.assign(new Error('no route'), { code: 'E1', response: { status: 500, data: { a: 1 } } });
const sandbox = () => ({
  payload: { a: { b: 1 }, list: [{ c: 1 }], at: new Date(0), id: new Id(7), bytes: Buffer.from('hey'), map: new Map([['k', { v: 1 }]]), fn: () => ({ x: 1 }) },
  helpers: {
    sync: (value) => ({ got: value }),
    later: async (value) => ({ got: value }),
    fails: () => { throw failWith; },
    failsLater: async () => { throw failWith; },
    emitter: () => new EventEmitter(),
    echo: (...args) => args.length,
  },
});

const run = (code, options = {}) => new VM({ timeout: 2000, sandbox: sandbox(), ...options }).run(`${REACH}\n${code}\n;return found;`);

const ROUTES = {
  'built-in functions': 'for (const f of [encodeURI, encodeURIComponent, decodeURI, decodeURIComponent, setTimeout, clearTimeout, setInterval, clearInterval]) reach(f, f.name);',
  'console and its methods': 'reach(console, "console"); reach(console.log, "log"); reach(console.log("x"), "result");',
  'Promise': 'reach(Promise, "Promise"); reach(Promise.resolve(1), "promise"); reach((async () => {})(), "async");',
  'the global object': 'reach(globalThis, "global"); reach(globalThis.constructor, "ctor"); reach(Object.getOwnPropertyDescriptor(globalThis, "payload"), "descriptor"); Object.defineProperty(globalThis, "own", { get() { return this; } }); reach(globalThis.own, "getter this");',
  'the input and everything in it': 'const walk = (v, l) => { reach(v, l); if (Object(v) === v && l.length < 60) for (const k of Reflect.ownKeys(v)) { let c; try { c = v[k]; } catch { continue; } if (Object(c) === c) walk(c, l + "." + String(k)); } }; walk(payload, "payload"); reach(payload.id.owner, "lazy"); reach(payload.id.toString, "method"); reach(payload.bytes.toString, "buffer method"); reach(payload.bytes.toJSON(), "buffer json"); reach([...payload.map.values()], "map"); reach(payload.fn(), "fn");',
  'timer handles': 'const t = setTimeout(() => {}, 1); reach(t, "handle"); for (const k of ["ref", "unref", "hasRef", "refresh", "close"]) { reach(t[k], k); reach(t[k](), k); }',
  'timer callback arguments': 'await new Promise((done) => { const cb = spy("callback"); setTimeout(new Proxy(() => done(), { apply(f, self, args) { reach(self, "this"); reach(args, "args"); f(); } }), 1, { z: 1 }); });',
  'helpers, their results and promises': 'reach(helpers, "helpers"); reach(helpers.sync, "sync"); reach(helpers.sync({ q: 1 }), "result"); reach(helpers.sync({ q: 1 }).got, "echoed"); const p = helpers.later({}); reach(p, "promise"); reach(p.then, "then"); reach(await p, "awaited");',
  'errors helpers throw': 'try { helpers.fails(); } catch (e) { reach(e, "sync"); reach(e.response, "response"); reach(e.stack, "stack"); } try { await helpers.failsLater(); } catch (e) { reach(e, "async"); reach(e.response.data, "data"); }',
  'an object with callbacks': 'const e = helpers.emitter(); reach(e, "emitter"); reach(e.on, "on"); reach(e.on("x", spy("listener")), "chain"); e.emit("x", { a: 1 }); await new Promise((r) => setTimeout(r, 5)); reach(e._events, "events");',
  'arguments with traps': `
    const trap = {}; for (const name of ["get", "has", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "set", "defineProperty"]) trap[name] = spy("trap " + name);
    try { helpers.echo(new Proxy({ a: 1 }, trap)); } catch {}
    const target = { a: 1, get b() { return 1; } };
    const real = {}; for (const name of ["get", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf"]) real[name] = new Proxy(Reflect[name], { apply(f, self, args) { reach(self, name); reach(args, name); return Reflect.apply(f, undefined, args); } });
    helpers.echo(new Proxy(target, real)); helpers.echo(new Proxy([1, 2], real));
    const getter = {}; Object.defineProperty(getter, "x", { enumerable: true, get: spy("getter") }); helpers.echo(getter);
    helpers.echo({ toJSON: spy("toJSON") });
    console.log({ toString: spy("toString"), [Symbol.toPrimitive]: spy("toPrimitive") });`,
  'changed prototypes': `
    const grab = (l) => function (...args) { reach(this, l); for (const a of args) reach(a, l); };
    const originals = [Promise.prototype.then, Array.prototype.push];
    for (const proto of [Object.prototype, Array.prototype, Object.getPrototypeOf(payload), Object.getPrototypeOf(payload.list)]) {
      for (const key of ["0", "1", "value", "ok", "kind", "ref", "pending", "get", "set", "data"]) {
        try { Object.defineProperty(proto, key, { configurable: true, set: grab("setter " + key), get() { reach(this, "getter " + key); return undefined; } }); } catch {}
      }
    }
    Array.prototype[Symbol.iterator] = function* () { reach(this, "iterator"); };
    Map.prototype.get = WeakMap.prototype.get = Map.prototype.set = grab("map");
    Function.prototype.call = Function.prototype.apply = Function.prototype.bind = grab("call");
    Object.keys = Reflect.apply = Reflect.ownKeys = grab("reflect");
    Promise.prototype.then = function (a, b) { reach(a, "then"); reach(b, "then"); return originals[0].bind ? this : this; };
    helpers.sync({ q: 1 }); helpers.later({ q: 1 }); try { helpers.fails(); } catch (e) { reach(e, "error"); }
    setTimeout(() => {}, 1);`,
  'errors at the stack limit': `
    const attempt = () => { try { attempt(); } catch (e) { reach(e, "deep"); } try { helpers.sync({ a: [1] }); } catch (e) { reach(e, "overflow"); throw e; } };
    for (let i = 0; i < 20; i += 1) { try { attempt(); } catch (e) { reach(e, "outer"); } }`,
  'stack trace hooks': `
    let frames = []; Error.prepareStackTrace = (error, trace) => { reach(error, "error"); reach(trace, "trace"); frames = trace; return ""; };
    try { helpers.fails(); } catch (e) { void e.stack; } void new Error().stack; try { null.x; } catch (e) { void e.stack; }
    for (const frame of frames) { reach(frame, "frame"); for (const name of ["getThis", "getFunction"]) { try { reach(frame[name](), name); } catch {} } }`,
};

describe('a script cannot reach the gateway', () => {
  it.each(Object.entries(ROUTES))('through %s', async (_name, code) => {
    // Kept outside the result, so routes that break the run itself still report.
    const seen = [];
    const given = sandbox();
    given.helpers.report = (label) => { seen.push(label); };
    const source = `${REACH.replace('found.push(label)', 'helpers.report(label)')}\nconst keep = helpers.report;\n${code}\n;return found;`;
    await new VM({ timeout: 4000, sandbox: given }).run(source).catch((error) => {
      if (/not defined|Unexpected|compilation/.test(error?.message)) throw error;
    });
    expect(seen).toEqual([]);
  }, 15000);

  it('the test itself notices an open sandbox', async () => {
    const vm = require('vm');
    const context = vm.createContext({ payload: {}, console: { log() {} } });
    expect(vm.runInContext(`(() => { ${REACH} reach(payload, "payload"); return found.length; })()`, context)).toBeGreaterThan(0);
  });

  it('through the result, the thrown value or a wrapper it closes early', async () => {
    const seen = [];
    const given = { report: (label) => { seen.push(label); } };
    const open = REACH.replace('found.push(label)', 'report(label)');
    const results = [
      'return { then: spy("then") };',
      'return new Proxy({}, { get: spy("get"), ownKeys: spy("keys") });',
      'const o = {}; Object.defineProperty(o, "message", { get: spy("message") }); throw o;',
      'const e = new Error("x"); for (const k of ["message", "stack", "name", "code"]) Object.defineProperty(e, k, { get: spy(k) }); throw e;',
      'const p = Promise.resolve(1); p.then = spy("own then"); p.constructor = { [Symbol.species]: spy("species") }; return p;',
    ];
    for (const code of results) {
      for (const allowAsync of [true, false]) {
        await new VM({ timeout: 300, sandbox: given, allowAsync }).run(`${open}\n${code}`).catch(() => {});
      }
    }
    const early = `})(); ${open.replace(/const /g, 'var ')} ({ get then() { reach(this, "early"); return undefined; } }); (function () {`;
    await new VM({ timeout: 300, sandbox: given, allowAsync: false }).run(early).catch(() => {});
    await new VM({ timeout: 300, sandbox: given, allowAsync: false }).run(`})(); ${open.replace(/const /g, 'var ')} throw new Proxy({}, { get: spy("thrown"), getPrototypeOf: spy("thrown") }); (function () {`).catch(() => {});
    expect(seen).toEqual([]);
  });

  it('through import()', async () => {
    for (const code of ['return import("fs");', 'await import /* x */ ("fs");', 'const f = () => `${import("fs")}`; f();']) {
      await expect(new VM({ timeout: 300 }).run(code)).rejects.toThrow('Scripts cannot load modules');
    }
  });

  it('through the transformation and scheduling helpers', async () => {
    const all = `${REACH} for (const [n, v] of Object.entries({ payload, context, http, hl7, lookup, skip, epoch, datetime, get, trim, log: context.log, get2: http.get, result: skip("x", {}), parsed: hl7.DEFAULT_SEPARATORS })) reach(v, n); return { found };`;
    expect(await applyScriptTransform(all, { a: 1 }, { orgId: 1 })).toEqual({ found: [] });
    const scheduled = `${REACH} for (const v of [event, context, parseDate, now(), addDays(now(), 1), toTimestamp, epoch, datetime, console]) reach(v, "x"); try { parseDate("x"); } catch (e) { reach(e, "e"); } if (found.length) throw new Error("open"); return Date.now();`;
    expect(typeof (await executeSchedulingScript(scheduled, { a: 1 }))).toBe('number');
  });

  it('a rejected promise left behind is described without running its code', () => {
    const vm = require('vm');
    const seen = [];
    const context = vm.createContext({ seen });
    const values = vm.runInContext('[new Proxy({}, { get() { seen.push("get"); }, getPrototypeOf() { seen.push("proto"); return null; } }), Object.defineProperty(new Error("x"), "message", { get() { seen.push("message"); } }), new Error("plain"), 5]', context);
    const described = Array.from(values, describeRejection);
    expect(described[2].message).toBe('plain');
    expect(described[3]).toBe(5);
    expect(seen).toEqual([]);
  });
});

describe('time limit', () => {
  const cases = {
    'a loop': 'for (;;) {}',
    'a loop after an await': 'await null; for (;;) {}',
    'a loop after a helper answers': 'await helpers.later(1); for (;;) {}',
    'a loop after a timer': 'await new Promise((r) => setTimeout(r, 1)); for (;;) {}',
    'a loop inside a timer': 'await new Promise(() => setTimeout(() => { for (;;) {} }, 1));',
    'promises that never end': 'const again = () => Promise.resolve().then(again); await again();',
    'a loop while the result is read': 'return { get x() { for (;;) {} } };',
    'waiting for nothing': 'await new Promise(() => {});',
  };
  it.each(Object.entries(cases))('ends %s', async (_name, code) => {
    const started = Date.now();
    await expect(new VM({ timeout: 200, sandbox: sandbox() }).run(code)).rejects.toThrow(/Script execution time(d out|out) after 200ms/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('an error in a timer fails the run instead of the gateway', async () => {
    await expect(new VM({ timeout: 500 }).run('await new Promise(() => setTimeout(() => { throw new Error("late"); }, 1));')).rejects.toThrow('late');
  });

  it('work a script starts and does not wait for still happens', async () => {
    const calls = [];
    const helpers = { first: async () => 'one', second: async (value) => { calls.push(value); } };
    await new VM({ timeout: 500, sandbox: { helpers } }).run('helpers.first().then((v) => helpers.second(v)); return 1;');
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(calls).toEqual(['one']);
  });
});

describe('values crossing the sandbox', () => {
  it('gives plain gateway objects back', async () => {
    const out = await new VM({ timeout: 500 }).run('return { a: [1, { b: new Date(5) }], m: new Map([["k", 1]]), n: Object.create(null) };');
    // Jest runs this file in its own realm: compare with what the sandbox module itself creates.
    const plain = Object.getPrototypeOf(out);
    expect(Object.getPrototypeOf(plain)).toBeNull();
    expect(out.a instanceof Array).toBe(true);
    expect(structuredClone(out).a[1].b.getTime()).toBe(5);
    expect(deserialize(serialize({ v: out.a })).v[1].b.getTime()).toBe(5);
  });

  it('keeps identity, class instances and bytes', async () => {
    const id = new Id(7);
    const payload = { id, bytes: Buffer.from('hey'), nested: { x: 1 } };
    const out = await new VM({ timeout: 500, sandbox: { payload } }).run(
      'return { id: payload.id, text: `${payload.id}`, json: JSON.stringify(payload.id), size: payload.id.size, b64: payload.bytes.toString("base64"), first: payload.bytes[0], bytes: payload.bytes, nested: payload.nested, twice: payload.nested };'
    );
    expect(out.id).toBe(id);
    expect(out).toMatchObject({ text: 'id-7', json: '"id-7"', size: 3, b64: 'aGV5', first: 104 });
    expect(out.bytes).toBe(payload.bytes);
    expect(out.nested).toBe(payload.nested);
    expect(out.twice).toBe(out.nested);
  });

  it('writes back only what the script changed', async () => {
    const payload = { a: 1, b: { c: 1 }, list: [1, 2, 3], frozen: Object.freeze({ z: 1 }) };
    const helpers = { wait: async () => { payload.a = 'changed meanwhile'; } };
    await new VM({ timeout: 500, sandbox: { payload, helpers } }).run('await helpers.wait(); payload.b.c = 2; payload.list.splice(1, 1); payload.d = { e: 1 }; let ro = false; try { payload.frozen.z = 2; } catch { ro = true; } payload.ro = ro;');
    expect(payload).toEqual({ a: 'changed meanwhile', b: { c: 2 }, list: [1, 3], frozen: { z: 1 }, d: { e: 1 }, ro: true });
  });

  it('writes changes back when the script fails too', async () => {
    const payload = { a: 1 };
    await expect(new VM({ timeout: 500, sandbox: { payload } }).run('payload.a = 2; throw new Error("x");')).rejects.toThrow('x');
    expect(payload.a).toBe(2);
  });

  it('gives a helper error back as the same error', async () => {
    const run2 = (code) => new VM({ timeout: 500, sandbox: { stop: () => { throw failWith; } } }).run(code);
    await expect(run2('stop();')).rejects.toBe(failWith);
    await expect(run2('try { stop(); } catch (e) { return [e.message, e.code, e.response.status, e.name]; }')).resolves.toEqual(['no route', 'E1', 500, 'Error']);
  });

  it('keeps circular data', async () => {
    const payload = { a: {} };
    payload.a.self = payload;
    const out = await new VM({ timeout: 500, sandbox: { payload } }).run('const x = { payload }; x.x = x; return x;');
    expect(out.x).toBe(out);
    expect(out.payload).toBe(payload);
  });
});
