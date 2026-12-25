'use strict';

/**
 * Secure VM Wrapper
 *
 * Runs saved scripts (transformations, scheduling, follow-ups, script jobs) with Node's
 * built-in vm module. A vm context is only as closed as what is put in it: one gateway object
 * inside it leads back to the gateway through `.constructor`. So nothing of the gateway goes in:
 *
 * - The script has its own built-ins (Object, Promise, encodeURI, ...).
 * - Data it is given (payload, context, helper results) is copied into a second, equally closed
 *   set of built-ins. Changes the script makes to that data are written back when it finishes,
 *   and a result that is the input is the caller's own object again.
 * - Helpers are functions of the script's side that hand a description of their arguments over
 *   (secure-vm-inside.js). Their errors and promises are made on the script's side too.
 * - Results come back as the gateway's own plain objects.
 *
 * Every stretch of script code, also after an `await` or in a timer, runs under the time limit.
 *
 * This still shares the gateway's process and memory. The isolated stage runtime
 * (stages/runtime) is the boundary for code that is not trusted at all.
 */

const vm = require('vm');
const { types } = require('util');
const { log } = require('../logger');
const { scriptSide, dataSide } = require('./secure-vm-inside');

// Time a script still gets for work it started and did not wait for, once its run has ended.
const TRAILING_WORK_MS = 1000;

const compile = (source, filename) => new vm.Script(source, { filename });
const SCRIPT_SIDE = compile(`(${scriptSide.toString()})`, 'secure-vm-script-side.js');
const DATA_SIDE = compile(`(${dataSide.toString()})`, 'secure-vm-data-side.js');
const PUMP = compile('__continue()', 'secure-vm-continue.js');

const REALM_OPTIONS = {
  name: 'SecureSandbox',
  codeGeneration: {
    strings: false, // Disable eval()
    wasm: false, // Disable WebAssembly
  },
};

// Dates a script creates come out as dates of another realm, as they always have: callers that
// ask `instanceof Date` (subject matching, HL7) must keep giving the answer they gave.
const foreignDate = vm.runInNewContext('(time) => new Date(time)');

const libraryScripts = new Map();

/**
 * A pure function whose result (an object of utilities) becomes globals of the script. It is
 * compiled inside, so it may only use its arguments and the functions named in `uses`.
 * @param {Function} factory
 * @param {{ uses?: Function[], args?: Array<string|number|boolean|null|undefined> }} [options]
 */
function insideScript(factory, { uses = [], args = [] } = {}) {
  const source = `(() => { 'use strict'; ${uses.map((fn) => `const ${fn.name} = ${fn.toString()};`).join('\n')}\nreturn (${factory.toString()}); })()`;
  if (!libraryScripts.has(source)) libraryScripts.set(source, compile(source, 'secure-vm-library.js'));
  return { script: libraryScripts.get(source), args };
}

const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';

/** The end of a prototype chain, or undefined when following it could run a script's code. */
function rootPrototype(value) {
  let current = value;
  for (;;) {
    if (types.isProxy(current)) return undefined;
    const next = Object.getPrototypeOf(current);
    if (next === null) return current;
    current = next;
  }
}

/** Whether Node ended the script. Its error can belong to the script's realm, so only its own field is read. */
function wasStopped(error) {
  if (types.isProxy(error) || !types.isNativeError(error)) return false;
  const code = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  return code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' || code === 'ERR_SCRIPT_EXECUTION_INTERRUPTED';
}

/**
 * import() would hand the script a promise and errors made by the gateway. Whether the word is
 * code or text is decided by the parser: `enum` is allowed everywhere `import` is, except as the
 * start of an expression.
 */
function assertNoImport(source) {
  if (!/\bimport\b/.test(source)) return;
  try {
    compile(source.replace(/\bimport\b/g, 'enum'), 'transformation-script.js');
  } catch (_error) {
    throw new Error('Scripts cannot load modules with import()');
  }
}

/** Plain data: `{}` of any realm, or an object without a prototype. */
function isPlain(value) {
  const proto = Object.getPrototypeOf(value);
  return proto === null || (Object.getPrototypeOf(proto) === null && Object.hasOwn(proto, 'hasOwnProperty'));
}

const setOwn = (target, key, value) =>
  Reflect.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });

const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const typedArrayName = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(TypedArrayPrototype, Symbol.toStringTag).get
);
const typedArrayLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'length').get);
const setBytes = Function.prototype.call.bind(TypedArrayPrototype.set);
const BYTE_TYPES = {
  Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array,
  Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
};

/** Moves values between the gateway and one run of a script. */
class Bridge {
  constructor({ make, makeHelper, onReply }) {
    this.make = make;
    this.makeHelper = makeHelper;
    this.onReply = onReply;
    this.helpers = [];
    this.lastPending = 0;
    this.copies = new WeakMap(); // gateway object -> the script's copy
    this.origins = new WeakMap(); // the script's copy -> gateway object
    this.opaque = new WeakSet(); // copies of class instances: never read back, only recognized
    this.imported = new WeakMap(); // gateway object -> what it held when it was copied in
    this.classes = new WeakMap(); // gateway prototype -> the script's prototype
    this.callbacks = new WeakMap(); // script function -> gateway function
  }

  // ── Gateway to script ─────────────────────────────────────────────────────

  link(value, copy) {
    this.copies.set(value, copy);
    this.origins.set(copy, value);
    return copy;
  }

  toScript(value) {
    if (!isObject(value)) return value;
    const known = this.copies.get(value) || (this.origins.has(value) ? value : undefined);
    if (known) return known;
    if (typeof value === 'function') return this.link(value, this.helper(value, value.name || 'helper'));
    if (Array.isArray(value)) return this.arrayToScript(value);
    if (types.isDate(value)) return this.dateToScript(value);
    if (types.isNativeError(value)) return this.errorToScript(value);
    if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) return this.bytesToScript(value);
    if (types.isRegExp(value)) return this.link(value, this.make.regexp(value.source, value.flags));
    if (types.isMap(value)) {
      const copy = this.link(value, this.make.map());
      for (const [key, item] of value) this.make.mapSet(copy, this.toScript(key), this.toScript(item));
      return copy;
    }
    if (types.isSet(value)) {
      const copy = this.link(value, this.make.set());
      for (const item of value) this.make.setAdd(copy, this.toScript(item));
      return copy;
    }
    return isPlain(value) ? this.objectToScript(value) : this.instanceToScript(value);
  }

  objectToScript(value) {
    const copy = this.link(value, Object.getPrototypeOf(value) === null ? this.make.bare() : this.make.object());
    const keys = Object.keys(value);
    const held = new Map();
    for (const key of keys) {
      const item = value[key];
      held.set(key, item);
      setOwn(copy, key, this.toScript(item));
    }
    this.imported.set(value, held);
    if (Object.isFrozen(value)) Object.freeze(copy);
    return copy;
  }

  arrayToScript(value) {
    const copy = this.link(value, this.make.array());
    const held = new Map();
    for (const key of Object.keys(value)) {
      const item = value[key];
      held.set(key, item);
      setOwn(copy, key, this.toScript(item));
    }
    if (copy.length !== value.length) Reflect.defineProperty(copy, 'length', { value: value.length });
    this.imported.set(value, held);
    if (Object.isFrozen(value)) Object.freeze(copy);
    return copy;
  }

  dateToScript(value) {
    const time = Date.prototype.getTime.call(value);
    this.imported.set(value, time);
    return this.link(value, this.make.date(time));
  }

  errorToScript(value) {
    const copy = this.link(value, this.make.error(String(value.message)));
    const hidden = (key, item) => Reflect.defineProperty(copy, key, { value: item, writable: true, enumerable: false, configurable: true });
    if (value.name !== 'Error') hidden('name', String(value.name));
    hidden('stack', String(value.stack));
    this.fieldsToScript(value, copy);
    this.imported.set(value, String(value.message));
    return copy;
  }

  /** A class instance (a database id, a stream): its own fields and methods, reached through the gateway. */
  instanceToScript(value) {
    const copy = this.make.object();
    Object.setPrototypeOf(copy, this.classToScript(Object.getPrototypeOf(value)));
    this.opaque.add(copy);
    this.link(value, copy);
    this.fieldsToScript(value, copy);
    return copy;
  }

  fieldsToScript(value, copy) {
    for (const key of Object.keys(value)) {
      const { value: item } = Object.getOwnPropertyDescriptor(value, key);
      if (item !== undefined && !isObject(item)) setOwn(copy, key, item);
      // Followed only when the script asks: a client error can lead to sockets and requests.
      else {
        Reflect.defineProperty(copy, key, {
          get: this.helper(() => value[key], key),
          set: this.helper((next) => { value[key] = next; }, key),
          enumerable: true,
          configurable: true,
        });
      }
    }
  }

  classToScript(proto) {
    if (proto === null) return null;
    if (Object.getPrototypeOf(proto) === null) return this.make.objectPrototype;
    if (proto === Uint8Array.prototype) return this.make.uint8ArrayPrototype;
    const known = this.classes.get(proto);
    if (known) return known;
    const copy = this.make.object();
    this.classes.set(proto, copy);
    Object.setPrototypeOf(copy, this.classToScript(Object.getPrototypeOf(proto)));
    for (const key of Reflect.ownKeys(proto)) {
      if (key === 'constructor') continue;
      const { value, get, set } = Object.getOwnPropertyDescriptor(proto, key);
      const descriptor = { enumerable: false, configurable: true };
      if (typeof value === 'function') Object.assign(descriptor, { value: this.helper(value, key, true), writable: true });
      else if (get || set) Object.assign(descriptor, { get: get && this.helper(get, key, true), set: set && this.helper(set, key, true) });
      else if (!isObject(value)) Object.assign(descriptor, { value, writable: true });
      else continue;
      Reflect.defineProperty(copy, key, descriptor);
    }
    return copy;
  }

  bytesToScript(value) {
    if (types.isAnyArrayBuffer(value) || types.isDataView(value)) {
      const buffer = types.isDataView(value) ? value.buffer : value;
      const copy = this.make.bytes('ArrayBuffer', buffer.byteLength);
      setBytes(new Uint8Array(copy), new Uint8Array(buffer));
      return this.link(value, copy);
    }
    const copy = this.make.bytes(typedArrayName(value), value.length);
    setBytes(copy, value);
    if (Buffer.isBuffer(value)) Object.setPrototypeOf(copy, this.classToScript(Object.getPrototypeOf(value)));
    return this.link(value, copy);
  }

  /** A function of the script's side that runs `fn` on the gateway's side. */
  helper(fn, name, isMethod = false) {
    this.helpers.push(fn);
    return this.makeHelper(this.helpers.length - 1, name, isMethod);
  }

  /** Runs a helper the script called. Never throws: the script would receive the gateway's error. */
  call(id, selfNode, argsNode) {
    try {
      const built = new Map();
      const args = this.fromScript(argsNode, built, true);
      const self = selfNode === undefined ? undefined : this.fromScript(selfNode, built, true);
      const result = Reflect.apply(this.helpers[id], self, args);
      if (!types.isPromise(result)) return { ok: true, value: this.toScript(result) };
      this.lastPending += 1;
      const pending = this.lastPending;
      const reply = (ok, value) => {
        try {
          this.onReply({ type: 'reply', id: pending, ok, value: this.toScript(value) });
        } catch (error) {
          this.onReply({ type: 'reply', id: pending, ok: false, value: this.toScript(error) });
        }
      };
      result.then((value) => reply(true, value), (error) => reply(false, error));
      return { pending };
    } catch (error) {
      return { ok: false, value: this.toScript(error) };
    }
  }

  // ── Script to gateway ─────────────────────────────────────────────────────

  /** What a script's object is, without running any of its code. */
  kindOf(value) {
    if (this.opaque.has(value)) return 'known';
    if (Array.isArray(value)) return 'array';
    if (types.isProxy(value)) return 'object';
    if (types.isDate(value)) return 'date';
    if (types.isNativeError(value)) return 'error';
    if (types.isRegExp(value)) return 'regexp';
    if (types.isMap(value)) return 'map';
    if (types.isSet(value)) return 'set';
    if (ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value)) return 'bytes';
    if (types.isNumberObject(value)) return 'number';
    if (types.isStringObject(value)) return 'string';
    if (types.isBooleanObject(value)) return 'boolean';
    return 'object';
  }

  /** The gateway's value for a description made by secure-vm-inside.js. */
  fromScript(node, built, asArgument = false) {
    if (!isObject(node)) return node;
    if (built.has(node)) return built.get(node);
    const origin = this.origins.get(node.ref);
    const remember = (value) => {
      built.set(node, value);
      return value;
    };
    const read = (child) => this.fromScript(child, built, asArgument);

    switch (node.kind) {
      case 'known':
        return remember(origin);
      case 'function':
        return remember(origin || (asArgument ? this.callbackFor(node.ref) : undefined));
      case 'array': {
        const target = remember(origin || []);
        const entries = [];
        for (const key of Object.keys(node.items)) entries.push([key, read(node.items[key])]);
        for (let i = 0; i < node.size; i += 1) entries.push([node.keys[i], read(node.fields[i])]);
        if (origin) {
          this.writeBack(origin, entries, node.length);
        } else {
          for (const [key, value] of entries) setOwn(target, key, value);
          if (target.length !== node.length) target.length = node.length;
        }
        return target;
      }
      case 'object': {
        const target = remember(origin || {});
        const entries = [];
        for (let i = 0; i < node.size; i += 1) {
          const field = node.fields[i];
          const value = read(field);
          // A function has no place in data; leaving it out is what JSON does.
          if (value === undefined && isObject(field) && field.kind === 'function') continue;
          entries.push([node.keys[i], value]);
        }
        if (origin) this.writeBack(origin, entries);
        else for (const [key, value] of entries) setOwn(target, key, value);
        return target;
      }
      case 'date':
        if (origin) {
          if (!Object.is(this.imported.get(origin), node.time)) origin.setTime(node.time);
          return remember(origin);
        }
        return remember(
          Object.getPrototypeOf(node.ref) === this.make.datePrototype ? new Date(node.time) : foreignDate(node.time)
        );
      case 'error':
        return remember(this.errorFromScript(node, origin, read));
      case 'regexp':
        return remember(new RegExp(node.source, node.flags));
      case 'map': {
        const target = remember(new Map());
        for (let i = 0; i < node.size; i += 1) target.set(read(node.keys[i]), read(node.fields[i]));
        return target;
      }
      case 'set': {
        const target = remember(new Set());
        for (let i = 0; i < node.size; i += 1) target.add(read(node.fields[i]));
        return target;
      }
      case 'bytes':
        return remember(this.bytesFromScript(node.ref, origin));
      default:
        return remember(undefined);
    }
  }

  errorFromScript(node, origin, read) {
    if (origin) {
      if (this.imported.get(origin) !== node.message) origin.message = node.message;
      return origin;
    }
    const error = new Error(node.message);
    const hidden = (key, value) => Object.defineProperty(error, key, { value, writable: true, enumerable: false, configurable: true });
    if (node.name !== 'Error') hidden('name', node.name);
    if (node.stack) hidden('stack', node.stack);
    for (let i = 0; i < node.size; i += 1) setOwn(error, node.keys[i], read(node.fields[i]));
    return error;
  }

  bytesFromScript(ref, origin) {
    if (types.isDataView(ref)) return origin || {};
    if (types.isAnyArrayBuffer(ref)) {
      if (types.isDataView(origin)) return origin;
      const source = new Uint8Array(ref);
      const target = origin || new ArrayBuffer(source.length);
      if (target.byteLength === source.length) setBytes(new Uint8Array(target), source);
      return target;
    }
    const target = origin || new BYTE_TYPES[typedArrayName(ref)](typedArrayLength(ref));
    setBytes(target, ref);
    return target;
  }

  callbackFor(ref) {
    const known = this.callbacks.get(ref);
    if (known) return known;
    const callback = (...args) => {
      this.onReply({ type: 'callback', fn: ref, args: this.toScript(args) });
    };
    this.callbacks.set(ref, callback);
    return callback;
  }

  /**
   * Repeat on the gateway's object what the script did to its copy. Only the script's own
   * changes: the gateway may have changed other fields while the script was waiting.
   */
  writeBack(origin, entries, length) {
    const held = this.imported.get(origin);
    if (!held || Object.isFrozen(origin)) return;
    const next = new Map(entries);
    const kept = [...held.keys()].filter((key) => next.has(key));
    const added = [...next.keys()].filter((key) => !held.has(key));
    const inPlace = [...kept, ...added];
    const reordered = [...next.keys()].some((key, i) => key !== inPlace[i]);

    for (const key of held.keys()) if (!next.has(key) || reordered) delete origin[key];
    for (const [key, value] of next) {
      if (reordered || !held.has(key) || !Object.is(held.get(key), value)) setOwn(origin, key, value);
    }
    if (length !== undefined && origin.length !== length && (length !== held.length || next.size !== held.size)) origin.length = length;
    this.imported.set(origin, next);
  }
}

class SecureVM {
  constructor(options = {}) {
    this.timeout = options.timeout || 60000; // Default 60 seconds
    this.sandbox = options.sandbox || {};
    this.library = options.library || []; // see insideScript()
    this.allowAsync = options.allowAsync !== false; // Default true
  }

  /**
   * Run code in sandboxed environment
   * @param {string} code - JavaScript code to execute
   * @returns {Promise<any>} Result of code execution
   */
  async run(code) {
    return new Promise((resolve, reject) => {
      try {
        // Wrap code in strict mode and async function
        const wrappedCode = this.allowAsync
          ? `'use strict'; (async function() { ${code} })()`
          : `'use strict'; (function() { ${code} })()`;
        const script = new vm.Script(wrappedCode, { filename: 'transformation-script.js', displayErrors: true });
        assertNoImport(wrappedCode);
        this._start(script, resolve, reject);
      } catch (error) {
        reject(new Error(`Script compilation failed: ${error.message}`));
      }
    });
  }

  /** @private */
  _start(script, resolve, reject) {
    const deadline = Date.now() + this.timeout;
    const timers = new Map();
    const jobs = [];
    let settled = false;
    let stopped = false; // ended by the time limit: nothing of the script runs again

    // Neither object has a prototype: `globalThis.constructor` must not find the gateway's.
    const globals = Object.create(null);
    const context = vm.createContext(globals, { ...REALM_OPTIONS, microtaskMode: 'afterEvaluate' });
    const dataContext = vm.createContext(Object.create(null), REALM_OPTIONS);

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      // Cancel any timers the script left running
      for (const handle of timers.values()) clearTimeout(handle);
      timers.clear();
      fn(value);
    };
    const timeoutHandle = setTimeout(() => {
      finish(reject, new Error(`Script execution timeout after ${this.timeout}ms`));
    }, this.timeout);

    /** Runs a compiled script, then the promise work it leaves, within the time that is left. */
    const enter = (compiled, options = {}) =>
      compiled.runInContext(context, {
        ...options,
        // Showing the source line would read the thrown value here, outside the script's realm.
        displayErrors: false,
        timeout: Math.max(1, deadline - Date.now(), settled ? TRAILING_WORK_MS : 0),
      });
    const timeLimitError = () => new Error(`Script execution timed out after ${this.timeout}ms`);
    const hand = (job) => {
      if (stopped) return;
      jobs.push(job);
      try {
        enter(PUMP);
      } catch (error) {
        stopped = true;
        finish(reject, wasStopped(error) ? timeLimitError() : new Error('Script execution failed'));
      }
    };

    let bridge;
    const inside = SCRIPT_SIDE.runInContext(context)({
      kindOf: (value) => bridge.kindOf(value),
      call: (id, self, args) => bridge.call(id, self, args),
      nextJob: () => jobs.shift() || null,
      settle: (outcome) => {
        const built = new Map();
        const value = bridge.fromScript(outcome.value, built);
        if (outcome.inputs) bridge.fromScript(outcome.inputs, built);
        finish(outcome.ok ? resolve : reject, value);
      },
      timer: (id, ms, repeat) => {
        clearTimeout(timers.get(id));
        if (settled) return;
        const fire = () => {
          if (!repeat) timers.delete(id);
          hand({ type: 'timer', id });
        };
        timers.set(id, repeat ? setInterval(fire, ms) : setTimeout(fire, ms));
      },
      clear: (id) => {
        clearTimeout(timers.get(id));
        timers.delete(id);
      },
    });
    const make = DATA_SIDE.runInContext(dataContext)();
    bridge = new Bridge({ make, makeHelper: inside.makeHelper, onReply: hand });

    try {
      this._fillGlobals({ globals, dataContext, bridge, inside });
    } catch (error) {
      finish(reject, error);
      return;
    }

    let result;
    try {
      result = enter(script, { breakOnSigint: true });
    } catch (error) {
      if (wasStopped(error)) {
        stopped = true;
        finish(reject, timeLimitError());
      } else {
        hand({ type: 'thrown', value: error });
      }
      return;
    }
    // Not looked at here: it is the script's object, and only the script's side may read it.
    hand({ type: 'result', value: result });
  }

  /** @private */
  _fillGlobals({ globals, dataContext, bridge, inside }) {
    const given = {
      // Custom console that logs securely
      console: {
        log: (...args) => log('debug', 'Script console.log', { message: args.join(' ') }),
        warn: (...args) => log('warn', 'Script console.warn', { message: args.join(' ') }),
        error: (...args) => log('error', 'Script console.error', { message: args.join(' ') }),
      },
      ...this.sandbox,
    };
    const inputs = [];
    for (const [key, value] of Object.entries(given)) {
      globals[key] = bridge.toScript(value);
      if (isObject(globals[key])) inputs.push(globals[key]);
    }
    inside.setInputs(inputs);
    for (const { script, args } of this.library) {
      Object.assign(globals, script.runInContext(dataContext)(...args));
    }
    Object.assign(globals, inside.timers);
    Object.defineProperty(globals, '__continue', { value: inside.pump });
  }
}

/**
 * A rejection reason that is safe to log. A script's own error objects are described from the
 * outside, because reading them could run the script's code in the gateway.
 */
function describeRejection(reason) {
  if (!isObject(reason)) return reason;
  const root = rootPrototype(reason);
  if (root === Object.prototype) return reason;
  const message = types.isProxy(reason) ? undefined : Object.getOwnPropertyDescriptor(reason, 'message')?.value;
  return new Error(typeof message === 'string' ? message : 'A script left a rejected promise behind');
}

/**
 * Create a secure VM instance (compatible with vm2 API)
 * @param {Object} options - VM options
 * @returns {SecureVM} VM instance
 */
function createSecureVM(options = {}) {
  return new SecureVM(options);
}

module.exports = {
  VM: SecureVM,
  createSecureVM,
  insideScript,
  describeRejection,
};
