'use strict';

/**
 * A frozen event loop (an endless loop, a synchronous call that never returns)
 * stops every worker and request, and no timer in this thread can notice. A
 * second thread watches a counter the event loop advances and kills the process
 * when it stops moving, so that Docker starts it again.
 *
 * It counts missed checks rather than elapsed time, so a paused virtual machine,
 * which stops both threads, is not mistaken for a freeze.
 */

const { Worker } = require('worker_threads');

const watcher = `
  const { workerData } = require('worker_threads');
  const fs = require('fs');
  const beats = new Int32Array(workerData.buffer);
  let seen = -1;
  let missed = 0;
  setInterval(() => {
    const current = Atomics.load(beats, 0);
    missed = current === seen ? missed + 1 : 0;
    seen = current;
    if (missed < workerData.missedChecks) return;
    fs.writeSync(2, 'The event loop stopped responding: ending the process so it is restarted\\n');
    process.kill(process.pid, 'SIGKILL');
  }, workerData.checkMs);
`;

function startEventLoopWatchdog({ checkMs = 5000, missedChecks = 24 } = {}) {
  const buffer = new SharedArrayBuffer(4);
  const beats = new Int32Array(buffer);
  const beat = setInterval(() => Atomics.add(beats, 0, 1), Math.floor(checkMs / 2));
  beat.unref();
  const thread = new Worker(watcher, { eval: true, workerData: { buffer, checkMs, missedChecks } });
  thread.unref();
  return () => {
    clearInterval(beat);
    return thread.terminate();
  };
}

module.exports = { startEventLoopWatchdog };
