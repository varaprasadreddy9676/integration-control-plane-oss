'use strict';

/**
 * The two pieces of secure-vm.js that run inside a script's own realms. They are never called
 * here: secure-vm.js compiles their source text in the script's contexts, so nothing in them may
 * refer to anything outside the function.
 *
 * scriptSide is the only code that touches both a script's objects and the gateway's functions.
 * Two rules keep the gateway unreachable:
 *   - a gateway function, object or error never leaves these closures. Errors a gateway call
 *     throws unexpectedly (a stack overflow) are caught without being looked at and replaced.
 *   - a script's objects are read here, not by the gateway: reading one can run the script's code
 *     (getters, proxies), and that code would be handed objects of whoever is reading.
 * Every built-in is captured before the script starts and records have no prototype, so a script
 * that changes Array.prototype or Promise.prototype only changes its own data.
 */
function scriptSide(host) {
  'use strict';
  const { kindOf: hostKindOf, call: hostCall, nextJob: hostNextJob, settle: hostSettle, timer: hostTimer, clear: hostClear } = host;
  const uncurry = Function.prototype.bind.bind(Function.prototype.call);
  const OwnPromise = Promise;
  const OwnMap = Map;
  const OwnWeakMap = WeakMap;
  const OwnRangeError = RangeError;
  const OwnTypeError = TypeError;
  const { apply } = Reflect;
  const keysOf = Object.keys;
  const freeze = Object.freeze;
  const hasOwn = uncurry(Object.prototype.hasOwnProperty);
  const mapGet = uncurry(Map.prototype.get);
  const mapSet = uncurry(Map.prototype.set);
  const mapDelete = uncurry(Map.prototype.delete);
  const mapForEach = uncurry(Map.prototype.forEach);
  const setForEach = uncurry(Set.prototype.forEach);
  const weakGet = uncurry(WeakMap.prototype.get);
  const weakSet = uncurry(WeakMap.prototype.set);
  const dateTime = uncurry(Date.prototype.getTime);
  const numberValue = uncurry(Number.prototype.valueOf);
  const stringValue = uncurry(String.prototype.valueOf);
  const booleanValue = uncurry(Boolean.prototype.valueOf);
  const regexpSource = uncurry(Object.getOwnPropertyDescriptor(RegExp.prototype, 'source').get);
  const regexpFlags = uncurry(Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags').get);
  const TOO_DEEP = 'Maximum call stack size exceeded';

  const textOr = (value, fallback) => (typeof value === 'string' ? value : fallback);

  function kindOf(value) {
    let kind = null;
    try {
      kind = hostKindOf(value);
    } catch {
      kind = null;
    }
    if (kind === null) throw new OwnRangeError(TOO_DEEP);
    return kind;
  }

  function copyFields(value, node, seen, from) {
    const keys = keysOf(value);
    node.keys = { __proto__: null };
    node.fields = { __proto__: null };
    let size = 0;
    for (let i = from; i < keys.length; i += 1) {
      node.keys[size] = keys[i];
      node.fields[size] = copy(value[keys[i]], seen);
      size += 1;
    }
    node.size = size;
  }

  function copyArray(value, node, seen) {
    const length = value.length >>> 0;
    node.length = length;
    node.items = { __proto__: null };
    let present = 0;
    for (let i = 0; i < length; i += 1) {
      const item = value[i];
      if (item === undefined && !hasOwn(value, i)) continue;
      node.items[i] = copy(item, seen);
      present += 1;
    }
    copyFields(value, node, seen, present);
  }

  function copyEntries(value, node, seen, forEach) {
    node.keys = { __proto__: null };
    node.fields = { __proto__: null };
    let size = 0;
    forEach(value, (item, key) => {
      node.keys[size] = copy(key, seen);
      node.fields[size] = copy(item, seen);
      size += 1;
    });
    node.size = size;
  }

  /** A description of a script's value the gateway can read without running the script's code. */
  function copy(value, seen) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    const known = mapGet(seen, value);
    if (known !== undefined) return known;
    const kind = typeof value === 'function' ? 'function' : kindOf(value);
    if (kind === 'number') return numberValue(value);
    if (kind === 'string') return stringValue(value);
    if (kind === 'boolean') return booleanValue(value);
    const node = { __proto__: null, kind, ref: value };
    mapSet(seen, value, node);
    if (kind === 'array') {
      copyArray(value, node, seen);
    } else if (kind === 'date') {
      node.time = dateTime(value);
    } else if (kind === 'regexp') {
      node.source = textOr(regexpSource(value), '');
      node.flags = textOr(regexpFlags(value), '');
    } else if (kind === 'map') {
      copyEntries(value, node, seen, mapForEach);
    } else if (kind === 'set') {
      copyEntries(value, node, seen, setForEach);
    } else if (kind === 'error') {
      node.name = textOr(value.name, 'Error');
      node.message = textOr(value.message, '');
      node.stack = textOr(value.stack, '');
      copyFields(value, node, seen, 0);
    } else if (kind === 'object') {
      const { toJSON } = value;
      if (typeof toJSON === 'function') {
        const json = copy(apply(toJSON, value, ['']), seen);
        if (json !== node) {
          mapDelete(seen, value);
          return json;
        }
      }
      copyFields(value, node, seen, 0);
    }
    return node;
  }

  // ── Calls from the script to the gateway ──────────────────────────────────
  const waiting = { __proto__: null };

  function callHost(id, isMethod, self, args) {
    const seen = new OwnMap();
    const argsNode = copy(args, seen);
    const selfNode = isMethod ? copy(self, seen) : undefined;
    let reply = null;
    try {
      reply = hostCall(id, selfNode, argsNode);
    } catch {
      reply = null;
    }
    if (reply === null) throw new OwnRangeError(TOO_DEEP);
    if (reply.pending) {
      const { pending } = reply;
      return new OwnPromise((resolve, reject) => {
        waiting[pending] = { __proto__: null, resolve, reject };
      });
    }
    if (!reply.ok) throw reply.value;
    return reply.value;
  }

  const makeHelper = (id, name, isMethod) =>
    ({
      [name](...args) {
        return callHost(id, isMethod, this, args);
      },
    })[name];

  // ── Timers ────────────────────────────────────────────────────────────────
  const callbacks = { __proto__: null };
  const timerIds = new OwnWeakMap();
  let lastTimer = 0;

  function startTimer(name, repeat, callback, delay, args) {
    if (typeof callback !== 'function') throw new OwnTypeError(`${name} needs a function`);
    const ms = +delay;
    lastTimer += 1;
    const id = lastTimer;
    const arm = () => {
      callbacks[id] = { __proto__: null, callback, args, repeat };
      try {
        hostTimer(id, ms, repeat);
      } catch {
        delete callbacks[id];
      }
    };
    arm();
    const handle = {
      ref() { return handle; },
      unref() { return handle; },
      hasRef() { return true; },
      refresh() { arm(); return handle; },
      close() { stopTimer(handle); return handle; },
      [Symbol.toPrimitive]() { return id; },
    };
    weakSet(timerIds, handle, id);
    return handle;
  }

  function stopTimer(handle) {
    const id = handle !== null && typeof handle === 'object' ? weakGet(timerIds, handle) : handle;
    if (typeof id !== 'number' && typeof id !== 'string') return;
    delete callbacks[id];
    try {
      hostClear(+id);
    } catch {
      // Nothing to stop.
    }
  }

  const timers = {
    setTimeout(callback, delay, ...args) { return startTimer('setTimeout', false, callback, delay, args); },
    setInterval(callback, delay, ...args) { return startTimer('setInterval', true, callback, delay, args); },
    clearTimeout(handle) { stopTimer(handle); },
    clearInterval(handle) { stopTimer(handle); },
  };

  // ── Work the gateway hands in ─────────────────────────────────────────────
  let inputs = [];

  function settle(ok, value) {
    let outcome;
    try {
      const seen = new OwnMap();
      outcome = { __proto__: null, ok, value: copy(value, seen), inputs: copy(inputs, seen) };
    } catch (error) {
      // Reading the result failed (a getter threw, it is nested too deeply): the run failed.
      try {
        outcome = { __proto__: null, ok: false, value: copy(error, new OwnMap()), inputs: undefined };
      } catch {
        outcome = { __proto__: null, ok: false, value: undefined, inputs: undefined };
      }
    }
    try {
      hostSettle(outcome);
    } catch {
      // The run's own time limit ends it.
    }
  }

  async function observe(result) {
    let value;
    try {
      value = await result;
    } catch (error) {
      settle(false, error);
      return;
    }
    settle(true, value);
  }

  function runJob(job) {
    if (job.type === 'reply') {
      const entry = waiting[job.id];
      delete waiting[job.id];
      if (!entry) return;
      if (job.ok) entry.resolve(job.value);
      else entry.reject(job.value);
    } else if (job.type === 'timer') {
      const entry = callbacks[job.id];
      if (!entry) return;
      if (!entry.repeat) delete callbacks[job.id];
      apply(entry.callback, undefined, entry.args);
    } else if (job.type === 'callback') {
      apply(job.fn, undefined, job.args);
    } else if (job.type === 'result') {
      observe(job.value);
    } else if (job.type === 'thrown') {
      settle(false, job.value);
    }
  }

  function pump() {
    for (;;) {
      let job = null;
      try {
        job = hostNextJob();
      } catch {
        job = null;
      }
      if (job === null) return;
      try {
        runJob(job);
      } catch (error) {
        settle(false, error);
      }
    }
  }

  return {
    pump: freeze(pump),
    makeHelper,
    timers,
    setInputs: (list) => { inputs = list; },
  };
}

/** Builds the script's copies of gateway data. Called by the gateway only. */
function dataSide() {
  'use strict';
  const OwnDate = Date;
  const OwnRegExp = RegExp;
  const OwnMap = Map;
  const OwnSet = Set;
  const OwnError = Error;
  const uncurry = Function.prototype.bind.bind(Function.prototype.call);
  const byteTypes = {
    __proto__: null,
    ArrayBuffer, Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array,
    Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
  };
  return {
    object: () => ({}),
    bare: () => ({ __proto__: null }),
    array: () => [],
    date: (time) => new OwnDate(time),
    regexp: (source, flags) => new OwnRegExp(source, flags),
    map: () => new OwnMap(),
    mapSet: uncurry(Map.prototype.set),
    set: () => new OwnSet(),
    setAdd: uncurry(Set.prototype.add),
    error: (message) => new OwnError(message),
    bytes: (type, length) => new byteTypes[type](length),
    objectPrototype: Object.prototype,
    datePrototype: Date.prototype,
    uint8ArrayPrototype: Uint8Array.prototype,
  };
}

module.exports = { scriptSide, dataSide };
