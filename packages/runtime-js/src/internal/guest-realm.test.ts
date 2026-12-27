import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

// In Node itself, as in a Worker: Node's names stay, each other goes. `SafeMap` is one of `primordials`.
it("keeps Node's names and takes the embedder's", () => {
  const program = `
const names = () => Object.getOwnPropertyNames(globalThis);
const nodes = names();
Object.assign(globalThis, { WorkerGlobalScope: class {}, SafeMap: 1, setting: 1, '': 1 });
const { installGuestRealm } = await import(${JSON.stringify(new URL('./guest-realm.ts', import.meta.url).href)});
installGuestRealm();
const after = names();
console.log(JSON.stringify({
  extra: after.filter((name) => !nodes.includes(name)),
  gone: nodes.filter((name) => !after.includes(name)),
}));`;
  const out = execFileSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-'],
    { input: program, encoding: 'utf8' },
  );
  expect(JSON.parse(out)).toEqual({ extra: ['ª'], gone: [] });
});

// In a page's own words: `tests/no-coi/no-coi-embedder-worker.spec.ts`.
it("with keepAssigned the embedder's stay and the browser's go, set by the embedder or not", () => {
  const program = `
const nodes = Object.getOwnPropertyNames(globalThis);
class DedicatedWorkerGlobalScope {}
Object.defineProperty(DedicatedWorkerGlobalScope.prototype, 'location', { value: 1, configurable: true, writable: true });
Object.setPrototypeOf(globalThis, DedicatedWorkerGlobalScope.prototype);
const { atob } = globalThis;
delete globalThis.atob;
Object.defineProperty(DedicatedWorkerGlobalScope.prototype, 'atob', {
  value: { atob(text) { if (this !== globalThis) throw new TypeError('Illegal invocation'); return atob(text); } }.atob,
  configurable: true, enumerable: true, writable: true });
const own = (name, value, enumerable) =>
  Object.defineProperty(globalThis, name, { value, enumerable, writable: true, configurable: true });
own('WorkerGlobalScope', class {}, false);
own('Request2D', class {}, false);
own('location', 2, true);
own('postMessage', () => {}, true);
own('webkitRequestFileSystem', () => {}, true);
globalThis.WorkerGlobalScope = undefined;
Object.assign(globalThis, {
  hostCall() {},
  HostClass: class { static get name() { throw new Error('read'); } },
  HostProxy: new Proxy(function HostProxy() {}, {}),
  max: Math.max,
  hostValue: 1,
  webkitBridge: 1,
});
const read = () => 1;
Object.defineProperty(globalThis, 'hostGetter', { get: read.bind(null), enumerable: true, configurable: true });
const get = Object.getOwnPropertyDescriptor(class { static get onmessage() {} }, 'onmessage').get.bind(null);
Object.defineProperty(get, 'name', { value: 'get onmessage' }); // native by its source and its name
Object.defineProperty(globalThis, 'onmessage', { get, enumerable: true, configurable: true });
const { installGuestRealm } = await import(${JSON.stringify(new URL('./guest-realm.ts', import.meta.url).href)});
installGuestRealm(true);
if (({ atob: globalThis.atob }).atob('dGV4dA==') !== 'text' || globalThis.atob.name !== 'atob') throw new Error('atob');
console.log(JSON.stringify(Object.getOwnPropertyNames(globalThis).filter((name) => !nodes.includes(name) || name === 'atob')));`;
  const out = execFileSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-'],
    { input: program, encoding: 'utf8' },
  );
  expect(JSON.parse(out)).toEqual([
    'hostCall',
    'HostClass',
    'HostProxy',
    'max',
    'hostValue',
    'webkitBridge',
    'hostGetter',
    'ª',
    'atob',
  ]);
});
