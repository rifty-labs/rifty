import type { ParityCase } from '../../src/types.ts';

// A server over a `MessagePort` that enters each request's store in the message handler: a message
// acknowledges a chunk of one request, whose stream goes on, and starts the next request.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { Readable, Writable, pipeline } = require('node:stream');
    const S = new AsyncLocalStorage();
    const { port1: client, port2: server } = new MessageChannel();
    const seen = {};
    const see = (id, where) => { (seen[id + ' ' + where] ??= new Set()).add(S.getStore()); };
    const waiting = new Map();
    const response = (id) => new Writable({ highWaterMark: 1, objectMode: true, write(_, __, done) { see(id, 'write'); waiting.set(id, done); setImmediate(() => client.postMessage(id)); } });
    const kinds = [
      (id, done) => pipeline(async function* () { for (let i = 0; i < 4; i++) { see(id, 'generator'); yield i; } }, response(id), done),
      (id, done) => pipeline(Readable.from([1, 2, 3]), async function* (from) { for await (const c of from) { see(id, 'stage'); yield c; } }, response(id), done),
    ];
    let started = 0, open = 0;
    const alive = setInterval(() => {}, 5);
    server.onmessage = ({ data }) => {
      const done = waiting.get(data);
      waiting.delete(data);
      done?.();
      if (started === 16) return;
      const id = 'r' + started;
      open++;
      S.enterWith(id);
      kinds[started++ % kinds.length](id, () => {
        see(id, 'done');
        if (--open > 0 || started < 16) return;
        clearInterval(alive);
        client.close();
        for (const [k, v] of Object.entries(seen).sort()) console.log(k, [...v].join());
      });
    };
    for (let i = 0; i < 6; i++) client.postMessage('');
  `,
};

export default c;
