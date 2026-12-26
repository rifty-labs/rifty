import { runPrograms } from '../domain/run-programs.ts';

const log = "const log = (...parts) => require('node:fs').writeSync(1, parts.join(' ') + '\\n');";

export default runPrograms({
  'captured.js': `${log}
const { setUncaughtExceptionCaptureCallback: set, hasUncaughtExceptionCaptureCallback: has } = process;
log(set.name, set.length, has.name, has.length, has());
for (const wrong of [5, undefined, {}]) try { set(wrong); } catch (e) { log(e.code, e.message); }
set((e) => { log('captured', e.message); });
log(has());
try { set(() => {}); } catch (e) { log(e.code, e.name, e.message); }
try { require('node:domain'); } catch (e) { log(e.code, e.name, e.message); }
process.on('uncaughtException', (e) => log('listener', e.message));
process.on('uncaughtExceptionMonitor', (e, origin) => log('monitor', e.message, origin));
process.on('exit', (code) => log('exit', code));
setTimeout(() => { throw new Error('timer'); }, 1);
setTimeout(() => { Promise.reject(new Error('rejected')); }, 5);
setTimeout(() => { set(null); log(has()); throw new Error('free'); }, 15);
throw new Error('main');
`,
  'throws.js': `${log}
process.on('exit', (code) => log('exit', code));
process.setUncaughtExceptionCaptureCallback(() => { throw new Error('its own'); });
setTimeout(() => log('never'), 1);
throw new Error('main');
`,
  'domain-owns-it.js': `${log}
const domain = require('node:domain');
try { process.setUncaughtExceptionCaptureCallback(() => {}); } catch (e) {
  log(e.code, e.name, e.message);
  log(e.stack.includes('-'.repeat(40)), e.stack.includes('require(\`domain\`) at this point'));
}
const d = domain.create();
log(process.hasUncaughtExceptionCaptureCallback());
d.run(() => log(process.hasUncaughtExceptionCaptureCallback()));
d.on('error', () => {});
d.run(() => log(process.hasUncaughtExceptionCaptureCallback()));
`,
});
