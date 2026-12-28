import type { ParityCase } from '../../src/types.ts';

/** The process-wide Happy Eyeballs defaults (playwright sets the timeout while it loads). */
export default {
  kind: 'http',
  code: `
const net = require('node:net');
const show = (name, run) => { try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message); } };
const { getDefaultAutoSelectFamily: family, setDefaultAutoSelectFamily: setFamily } = net;
const { getDefaultAutoSelectFamilyAttemptTimeout: timeout, setDefaultAutoSelectFamilyAttemptTimeout: setTimeoutMs } = net;
console.log([family, setFamily, timeout, setTimeoutMs].map((f) => f.name + f.length).join());
console.log(family(), timeout());
show('false', () => setFamily(false) + ' ' + family());
for (const value of [1, undefined, 'true']) show('family', () => setFamily(value));
for (const value of [0, -1, 1, 9, 10, 11, 1.5, NaN, '5', 2 ** 31 - 1, 2 ** 31, undefined]) {
  show('timeout ' + String(value), () => setTimeoutMs(value) + ' ' + timeout());
}
// The runner's next case has the same module.
setFamily(true);
setTimeoutMs(250);
`,
} satisfies ParityCase;
