/**
 * A seeded program of domain scenarios, one at a time: a body logs the domain it runs in, enters and
 * leaves domains, throws, and goes on in at most one callback, so every line's order is given.
 * Every rejection is handled: rifty tells one nobody handles to the process, Node to a domain
 * (ADR-0672 §4, compat modules.md), so from there on the two would run different programs.
 */
export const domainProgram = (seed: number, scenarios: number): string => `
const domain = require('node:domain');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const { AsyncResource, AsyncLocalStorage } = require('node:async_hooks');
let state = ${seed} | 0;
const random = (n) => { // mulberry32
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) % n;
};
const say = (...parts) => { fs.writeSync(1, parts.join(' ') + '\\n'); };
const id = (d) => (d ? d.id : 'none'); // null or undefined: a job nobody sees may turn one to the other
const where = () => id(process.domain) + ' ' + (domain.active === process.domain) + ' [' + domain._stack.map(id).filter((d, i, all) => d !== all[i - 1]) + ']';
const store = new AsyncLocalStorage();
let pending = 0;
let depth = 0;
const later = (body) => { pending++; return (...args) => { pending--; body(...args); }; };
const domains = [];
const settled = (body) => { const go = later(body); return (...args) => { try { go(...args); } catch (e) { say('caught', e.message, where()); } }; }; // in a promise job
const make = (name, handler) => {
  const d = domain.create();
  d.id = name;
  if (handler) d.on('error', (error) => {
    say(name, 'got', error?.message ?? error, error?.domainThrown, id(error?.domain), 'in', where());
    handler();
  });
  domains.push(d);
};
const pick = () => domains[random(domains.length)];
const emitters = [new EventEmitter()];
let errors = 0;
const error = () => new Error('e' + ++errors);
const body = () => { // draws its steps when it runs
  const steps = 1 + random(3);
  for (let i = 0; i < steps; i++) if (step()) return;
};
const step = () => {
  if (depth > 6) return true;
  depth++;
  try { return one(); } finally { depth--; }
};
const inner = (name) => () => { say(name, where(), store.getStore()); body(); };
const one = () => {
  const kind = random(30);
  // One callback at a time: Node gives no order between a timer, an immediate and a file.
  if (pending > 0 && ((kind > 6 && kind < 14) || kind === 19 || kind > 21)) return true;
  switch (kind) {
    case 0: say('at', where()); return false;
    case 1: case 2: case 3: pick().run(inner('run')); return false;
    case 4: pick().bind(inner('bind'))(); return false;
    case 5: { const d = pick(); d.enter(); inner('enter')(); d.exit(); return false; }
    case 6: pick().exit(); say('exit', where()); return false;
    case 7: setTimeout(later(inner('timeout')), 1); return true;
    case 8: setImmediate(later(inner('immediate'))); return true;
    case 9: process.nextTick(later(inner('tick'))); return true;
    case 10: queueMicrotask(later(inner('microtask'))); return true;
    case 11: Promise.resolve().then(settled(inner('then'))); return true;
    case 12: { const go = settled(inner('await')); pick().run(async () => { await null; go(); }); return true; }
    case 13: fs.stat('.', later(inner('stat'))); return true;
    case 14: { const e = new EventEmitter(); emitters.push(e); say('emitter', id(e.domain)); return false; }
    case 15: { const e = emitters[random(emitters.length)]; e.once('x', inner('event')); e.emit('x'); e.removeAllListeners('x'); return false; }
    case 16: { const e = emitters[random(emitters.length)]; say('emit error', id(e.domain)); e.emit('error', error()); return false; }
    case 17: { const e = emitters[random(emitters.length)]; const d = pick(); if (random(2)) d.add(e); else d.remove(e); say('members', d.members.length, id(e.domain)); return false; }
    case 18: store.run(random(9), inner('store')); return false;
    case 19: { const go = later(AsyncResource.bind(inner('resource'))); const d = pick(); if (!process.domain) go(); else if (d === process.domain) pending--; else d.run(() => { setImmediate(go); }); return true; } // bound in one domain, called in another
    case 20: pick().intercept(inner('intercept'))(random(2) ? error() : null); return false;
    // Rejected; what the domain does next runs in the handler: before a tick queued ahead of the
    // rejection, Node runs that handler, rifty the tick (backlog runtime-js/next-tick-order-as-node).
    case 22: new Promise((resolve, reject) => reject(error())).catch(settled(inner('executor'))); return true;
    case 23: { const go = settled(inner('async')); pick().run(() => { (async () => { await null; throw error(); })().catch(go); }); return true; }
    case 24: { const go = settled(inner('finally')); pick().run(() => { Promise.reject(error()).finally(() => { say('settled', where()); pick().exit(); }).catch(go); }); return true; }
    case 25: {
      const go = settled(inner('for await'));
      const source = [async function* () { yield 1; }, async function* () { yield* [1]; }, () => [1]][random(3)];
      pick().run(async () => { for await (const _ of source()) go(); });
      say('walks', where());
      return true;
    }
    case 26: { // two calls of one generator, the second one rejects
      const go = settled(inner('generator'));
      const rows = async function* () { await null; yield where(); throw error(); };
      const g = rows();
      pick().run(() => { g.next().then(({ value }) => { say('yielded', value, 'to', where()); g.next().catch(go); }); });
      return true;
    }
    case 27: { // the engine calls a thenable's then in a job of its own
      const go = settled(inner('thenable'));
      const thenable = { then(resolve, reject) { say('then', where()); reject(error()); } };
      const how = [() => Promise.resolve(thenable), async () => thenable, () => Promise.resolve().then(() => thenable), async () => { await thenable; }][random(4)];
      pick().run(() => { how().catch(go); });
      return true;
    }
    case 28: { // rejected after the domain was left
      const go = settled(inner('left'));
      const d = pick();
      d.run(() => { (async () => { await null; d.exit(); say('left', where()); throw error(); })().catch(go); });
      return true;
    }
    case 29: { const go = settled(inner('rejected')); const d = pick(); d.run(() => { if (random(2)) d.exit(); else pick().enter(); Promise.reject(error()).catch(go); }); return true; }
    default: throw error();
  }
};
make('a', () => {});
make('b', () => {});
make('c', () => { // goes on, outside the store; its own error ends a process no other domain is active in
  if (random(2)) return;
  const nested = domain._stack.length > 0;
  try { store.exit(body); } catch (e) { say('c threw', e.message, nested); if (nested) throw e; }
});
make('d', ${seed} % 8 === 0 ? undefined : () => {}); // no handler: its error ends the process
process.on('unhandledRejection', (e) => { say('unhandled', e?.message, where()); });
process.on('uncaughtException', (e, origin) => { say('uncaught', e?.message, origin, where()); });
let left = ${scenarios};
const timer = setInterval(() => {
  if (pending > 0) return;
  if (left-- === 0) { clearInterval(timer); return; }
  say('# ' + left);
  setTimeout(later(inner('main')), 1);
}, 2);
process.on('exit', (code) => { say('exit', code); });
`;
