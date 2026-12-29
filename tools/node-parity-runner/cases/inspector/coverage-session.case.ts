export default {
  code: `
const i = require('inspector'); const P = require('inspector/promises');
const t = (n, f) => { try { console.log(n, f()); } catch (e) { console.log(n, e.name, e.code, e.message); } };
const cb = (n) => (e, r) => console.log(n, e && [e.name, e.code, e.message].join(), r && Object.keys(r).join());
const s = new i.Session();
t('not connected', () => s.post('Profiler.enable')); t('method', () => s.post(1)); s.connect(); t('twice', () => s.connect());
t('params', () => s.post('Profiler.enable', 1)); t('callback', () => s.post('Profiler.enable', null, 1));
s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, cb('start before enable')); s.post('Profiler.takePreciseCoverage', cb('take before')); s.post('Profiler.stopPreciseCoverage', cb('stop before'));
s.post('Profiler.enable', cb('enable')); s.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, cb('start'));
const o = new i.Session(); o.connect(); o.post('Profiler.enable'); o.post('Profiler.takePreciseCoverage', cb('other session')); o.post('Profiler.disable'); o.disconnect();
s.post('Profiler.takePreciseCoverage', cb('take')); s.post('Profiler.stopPreciseCoverage', cb('stop')); s.post('Profiler.takePreciseCoverage', cb('take after')); s.post('Profiler.disable', cb('disable'));
let id; s.post('Debugger.enable', (e, r) => { id = r.debuggerId; console.log(e, Object.keys(r).join(), /^-?\\d+\\.-?\\d+$/.test(id)); });
s.post('Debugger.enable', (e, r) => console.log(r.debuggerId === id)); s.post('Debugger.disable', cb('debugger off')); s.post('HeapProfiler.collectGarbage', (e, r) => { console.log('gc', e, r); setImmediate(() => rest()); });
const rest = (() => {
 s.on('mine', (x) => console.log('own event', x)); s.emit('mine', 1); s.disconnect(); s.disconnect(); t('gone', () => s.post('Profiler.enable'));
 const p = new P.Session(); console.log(p instanceof i.Session, p instanceof require('events')); p.post('Profiler.enable').then(null, (e) => console.log('promise', e.code)).then(async () => { p.connect(); console.log(await p.post('Profiler.enable')); await p.post('Profiler.takePreciseCoverage').catch((e) => console.log(e.message)); p.disconnect(); });
});`,
};
