import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export const timingProgram = `
const h = require('node:perf_hooks');
const p = globalThis.performance;
const log = (...args) => process.stdout.write(JSON.stringify(args) + '\\n');
const names = entries => entries.map(e => [e.entryType, e.name]);
log(p === performance, p === h.performance, names(p.getEntries()), names(p.getEntriesByType('resource')));
const mark = performance.markResourceTiming;
const info = {startTime: 5, endTime: 25, encodedBodySize: 18, decodedBodySize: 32,
  finalServiceWorkerStartTime: 6, redirectStartTime: 7, redirectEndTime: 8, postRedirectStartTime: 9,
  finalConnectionTimingInfo: {domainLookupStartTime:10, domainLookupEndTime:11, connectionStartTime:12,
    connectionEndTime:14, secureConnectionStartTime:13, ALPNNegotiatedProtocol:'h2'},
  finalNetworkRequestStartTime:15, finalNetworkResponseStartTime:16};
const e = mark(info, 'a', 'fetch', globalThis, '', {}, 201, 'cache');
log(mark.length, e, Object.keys(e.toJSON()), Object.prototype.toString.call(e),
  e instanceof PerformanceEntry, e instanceof h.PerformanceResourceTiming,
  PerformanceResourceTiming === h.PerformanceResourceTiming, PerformanceObserver === h.PerformanceObserver,
  PerformanceObserver.supportedEntryTypes.includes('resource'));
info.endTime++;
p.mark('a', {startTime: 3});
log(e.duration, names(p.getEntriesByName('a')), p.getEntriesByName('a','resource')[0] === e);
const fail = fn => { try { fn(); } catch (err) { return [err.name,err.code,err.message]; } };
log(...[() => mark(), () => mark({}, 'x','fetch',global,'validated'), () => mark({},undefined,'x',null,''),
  () => new PerformanceResourceTiming(), () => e.toJSON.call({}), () => new PerformanceObserver(),
  () => p.setResourceTimingBufferSize(), () => p.setResourceTimingBufferSize(1n),
  () => p.getEntriesByType(), () => p.getEntriesByName(), () => p.clearResourceTimings.call({}),
  () => new PerformanceObserver(()=>{}).observe({type:'resource',entryTypes:['resource']})].map(fail));
for (const options of [{ type: 'unknown' }, { entryTypes: 'bad' }]) {
  const probe = new PerformanceObserver(() => {});
  log(fail(() => probe.observe(options)), fail(() => probe.observe(
    options.type ? {entryTypes:['resource']} : {type:'resource'})));
  probe.disconnect();
}
const obs = new h.PerformanceObserver((list, owner) => {
  log(Object.prototype.toString.call(owner), Object.keys(PerformanceObserver.prototype),
    Object.prototype.toString.call(list), Object.keys(PerformanceObserverEntryList.prototype));
  log(owner === obs, list instanceof PerformanceObserverEntryList, names(list.getEntries()),
    names(list.getEntriesByName('a')), list.getEntriesByType('resource')[1] === e);
  obs.disconnect();
});
obs.observe({type:'resource',buffered:true});
const other = new PerformanceObserver(() => log('disconnected'));
other.observe({entryTypes:['resource']});
p.setResourceTimingBufferSize('1.9');
const { get, set } = Object.getOwnPropertyDescriptor(Performance.prototype, 'onresourcetimingbufferfull');
log(get.name, set.name, fail(() => get.call({})), fail(() => set.call({}, () => {})));
const target = new EventTarget();
set.call(target, 42);
p.onresourcetimingbufferfull = undefined;
log(get.call(target), p.onresourcetimingbufferfull === null);
let full = 0;
p.onresourcetimingbufferfull = ev => {
  log(ev.type, ev.target === p, ++full);
  if (full === 1) p.clearResourceTimings('a');
};
const b = h.performance.markResourceTiming({startTime:1,endTime:2}, 'b', 'other', null, 'local');
log(b, other.takeRecords()[0] === b, names(p.getEntries()));
other.disconnect();
require('timers').setImmediate(() => {
  log(names(p.getEntries()));
  p.clearResourceTimings();
  log(names(p.getEntries()), names(p.getEntriesByType('resource')));
  p.setResourceTimingBufferSize(-1);
  mark(info, 'negative','fetch',null,'');
  require('timers').setImmediate(() => {
    log(full, names(p.getEntriesByType('resource')));
    p.setResourceTimingBufferSize(250);
    mark(info, 'left by first command','fetch',null,'');
  });
});
`;

// pnpm 11.5.2 bundles Undici 7.26.0. A refused connection finishes a null body,
// reaching the timing callback without finished(ReadableStream).
export const fetchProgram = `
const { fetch, MockAgent } = require('undici-pnpm');
const agent = new MockAgent();
agent.disableNetConnect();
agent.get('http://localhost').intercept({path:'/test',method:'HEAD'}).reply(204);
(async () => {
  const error = await fetch('https://127.0.0.1:0/').catch(err => err.message);
  const response = await fetch('http://localhost/test',{method:'HEAD',dispatcher:agent});
  await agent.close();
  setImmediate(() => process.stdout.write(JSON.stringify([error,response.status,
    performance.getEntriesByType('resource').map(e => [e.name,e.initiatorType,e.responseStatus])])+'\\n'));
})();
`;

export function oracle(source: string) {
  return execFileSync(process.execPath, ['-e', source], { cwd: 'tests', encoding: 'utf8' });
}

export function undiciFiles() {
  const root = dirname(createRequire(import.meta.url).resolve('undici-pnpm'));
  return Object.fromEntries(
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => /^(lib\/.*\.js|index\.js|package\.json)$/.test(name))
      .map((name) => [`node_modules/undici-pnpm/${name}`, readFileSync(join(root, name), 'utf8')]),
  );
}
