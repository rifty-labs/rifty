// The globals a program sees: in this process, a forked one and a worker thread. Then what packages
// tell a browser by, and that the names are free to take, as test DOMs take them.
const { fork } = require('node:child_process');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

const names = new Set();
for (let owner = globalThis; owner; owner = Object.getPrototypeOf(owner))
  for (const name of Object.getOwnPropertyNames(owner))
    if (!name.startsWith('__') && globalThis[name] !== undefined) names.add(name);
const seen = [...names].sort().join(' ');

const once = (from) => new Promise((resolve) => from.once('message', resolve));
if (!isMainThread) parentPort.postMessage(seen);
else if (process.send) process.send(seen);
else
  (async () => {
    console.log(seen);
    console.log(await once(fork(__filename)));
    if (process.argv[2] !== 'no-thread') console.log(await once(new Worker(__filename)));
    console.log(
      typeof window,
      typeof document,
      typeof self,
      typeof importScripts,
      typeof XMLHttpRequest,
    );
    globalThis.self = globalThis;
    globalThis.addEventListener = () => 'mine';
    console.log(`${self === globalThis} ${addEventListener()}`);
  })();
