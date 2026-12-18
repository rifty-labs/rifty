import type { ParityCase } from '../../src/types.ts';

// execa constructs a ChildProcess to carry a synchronous spawn error.
export default {
  code: `
const { ChildProcess, spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const seen = [];
try {
  spawn('node', [], {timeout: -1});
} catch (error) {
  const child = new ChildProcess();
  seen.push(new ChildProcess({}, null, {}).spawnfile);
  seen.push(error.code, ChildProcess.length, child instanceof ChildProcess, child instanceof EventEmitter);
  for (const key of ['pid','stdin','stdout','stderr','stdio','spawnargs','spawnfile','exitCode','signalCode','connected','killed'])
    seen.push([key, Object.hasOwn(child, key), child[key]]);
  for (const event of ['spawn', 'exit', 'close']) child.on(event, () => seen.push(event));
  child.once('error', e => seen.push(e === error));
  const pipe = new PassThrough();
  Object.assign(child, {stdin: null, stdout: pipe, stderr: null, stdio: [null, pipe, null]});
  seen.push(child.stdout === child.stdio[1], child.kill(), child.killed, child.unref(), child.ref());
  for (const signal of [0, 9, 'sigterm', 'BOGUS', 99]) {
    try { seen.push(child.kill(signal)); } catch (e) { seen.push(e.code, e.message); }
  }
  child.emit('error', error);
  setImmediate(() => console.log(JSON.stringify(seen, (k,v) => v === undefined ? '<undefined>' : v)));
}`,
} satisfies ParityCase;
