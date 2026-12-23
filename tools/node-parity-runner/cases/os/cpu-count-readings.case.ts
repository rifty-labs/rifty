import type { ParityCase } from '../../src/types.ts';

/**
 * ADR-0629: the count is a sandbox setting (min(host cores, maxCpus), default 4), so it cannot
 * equal the oracle machine's. What Node guarantees holds in both: `navigator.hardwareConcurrency`
 * is `os.availableParallelism()`, a positive integer, and each `os.cpus()` entry keeps Node's
 * shape. `os.cpus().length` is not tied to it in Node (CPU affinity: `taskset -c 0,1` reads
 * 20/2/2 on a 20-core host), so rifty's agreement is asserted by the browser rows. `node-cli-eval`: rifty's physical node entry, a realm
 * the guest owns. The values: unit `guest-cpus.test.ts`, browser-unit and no-COI
 * `guest-cpu-count` (worker_threads and child processes too).
 */
const SOURCE = [
  "const os = require('node:os');",
  'const n = os.availableParallelism();',
  "console.log('agree', n === navigator.hardwareConcurrency);",
  "console.log('integer', Number.isSafeInteger(n) && n >= 1);",
  'const [a, b] = [os.cpus()[0], os.cpus()[0]];',
  "console.log('entry', Object.keys(a).join(), Object.keys(a.times).join());",
  "console.log('types', typeof a.model, typeof a.speed, Object.values(a.times).every((v) => typeof v === 'number'));",
  "console.log('fresh', a !== b, a.times !== b.times);",
].join('\n');

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: 1,
  nodeCliEval: { sequential: [{ label: 'readings', nodeArgv: ['-e', SOURCE] }] },
};

export default c;
