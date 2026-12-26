/**
 * A seeded program of domain scenarios, one at a time: a body logs the domain it runs in, enters and
 * leaves domains, throws, and goes on in at most one callback, so every line's order is given.
 * `apart`: for a host that tells a rejection some task later than Node. Who heard each one is said at
 * the end, and hearing it does nothing.
 */
export const domainProgram = (seed: number, scenarios: number, apart = false): string => `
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
const told = [];
const heard = ${seed} % 8 === 0 ? undefined : () => {};
const make = (name, handler) => {
  const d = domain.create();
  d.id = name;
  if (handler) d.on('error', (error) => {
    // Neither thrown nor emitted: rejected.
    if (${apart} && error?.domainThrown === undefined) { told.push(error.message + ' ' + name); return; }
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
  // Node loses the rejections it was to tell after one whose domain throws: declared (compat modules.md).
  if (heard === undefined && kind > 21 && kind !== 25) return true;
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
    case 11: Promise.resolve().then(later(inner('then'))); return true;
    case 12: { const go = later(inner('await')); pick().run(async () => { await null; try { go(); } catch (e) { say('caught', e.message, where()); } }); return true; }
    case 13: fs.stat('.', later(inner('stat'))); return true;
    case 14: { const e = new EventEmitter(); emitters.push(e); say('emitter', id(e.domain)); return false; }
    case 15: { const e = emitters[random(emitters.length)]; e.once('x', inner('event')); e.emit('x'); e.removeAllListeners('x'); return false; }
    case 16: { const e = emitters[random(emitters.length)]; say('emit error', id(e.domain)); e.emit('error', error()); return false; }
    case 17: { const e = emitters[random(emitters.length)]; const d = pick(); if (random(2)) d.add(e); else d.remove(e); say('members', d.members.length, id(e.domain)); return false; }
    case 18: store.run(random(9), inner('store')); return false;
    case 19: { const go = later(AsyncResource.bind(inner('resource'))); const d = pick(); if (!process.domain) go(); else if (d === process.domain) pending--; else d.run(() => { setImmediate(go); }); return true; } // bound in one domain, called in another
    case 20: pick().intercept(inner('intercept'))(random(2) ? error() : null); return false;
    // Nobody handles these.
    case 22: new Promise((resolve, reject) => reject(error())); return true;
    case 23: { const go = later(inner('async')); pick().run(() => { (async () => { await null; go(); })(); }); return true; }
    case 24: { const go = later(() => { say('settled', where()); pick().exit(); }); pick().run(() => { Promise.reject(error()).finally(go); }); return true; }
    case 25: {
      const go = later(inner('for await'));
      const source = [async function* () { yield 1; }, async function* () { yield* [1]; }, () => [1]][random(3)];
      pick().run(async () => { for await (const _ of source()) { try { go(); } catch (e) { say('caught', e.message, where()); } } });
      say('walks', where());
      return true;
    }
    case 26: { // two calls of one generator, the second one's rejection nobody's
      const go = later(inner('generator'));
      const rows = async function* () { await null; yield where(); go(); throw error(); };
      const g = rows();
      pick().run(() => { g.next().then(({ value }) => { say('yielded', value, 'to', where()); g.next(); }); });
      return true;
    }
    case 27: { // the engine calls a thenable's then in a job of its own
      const go = later(inner('thenable'));
      const thenable = { then(resolve, reject) { go(); reject(error()); } };
      const how = [() => Promise.resolve(thenable), async () => thenable, () => Promise.resolve().then(() => thenable), async () => { await thenable; }][random(4)];
      pick().run(() => { how(); });
      return true;
    }
    case 28: { // rejected after the domain was left
      const go = later(inner('left'));
      const d = pick();
      d.run(() => { (async () => { await null; go(); d.exit(); say('left', where()); throw error(); })(); });
      return true;
    }
    case 29: { const d = pick(); d.run(() => { if (random(2)) d.exit(); else pick().enter(); Promise.reject(error()); }); return true; }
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
make('d', heard); // no handler: its error ends the process
process.on('unhandledRejection', (e) => { if (${apart}) told.push(e.message + ' nobody'); else say('unhandled', e?.message, where()); });
process.on('uncaughtException', (e, origin) => { say('uncaught', e?.message, origin, where()); });
let idle = 0;
let left = ${scenarios};
const timer = setInterval(() => {
  if (pending > 0) { idle = 0; return; }
  if (idle++ < 2) return; // a rejection is told by now
  idle = 0;
  if (left-- === 0) { clearInterval(timer); return; }
  say('# ' + left);
  setTimeout(later(inner('main')), 1);
}, 2);
process.on('exit', (code) => { if (${apart}) say(told.sort().join('\\n')); say('exit', code); });
`;
