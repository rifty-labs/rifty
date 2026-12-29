import type { ParityCase } from '../../src/types.ts';

// What `process.hrtime(time)` asks of its argument, in Node's order; and each process has its own `hrtime`.
export default {
  stdin: [],
  patchesSharedRealm: true,
  setup: {
    files: {
      'project/child.cjs':
        'process.hrtime.bigint = () => 0n; console.log(typeof process.hrtime.bigint());',
    },
  },
  cwd: '/project',
  code: `
    const read = [];
    process.hrtime(new Proxy(process.hrtime(), { get(time, key) { if (key !== 'length') read.push(String(key)); return time[key]; } }));
    console.log(read.join());
    for (const time of [{ 0: 0, 1: 0 }, null, 5, 'ab', [], [1], [1, 2, 3], undefined]) {
      try { console.log(process.hrtime(time).length); } catch (error) { console.log(error.name, error.code, error.message); }
    }
    console.log(process.hrtime([0.5, 0])[0] % 1);
    require('node:child_process').execFile(process.execPath, ['child.cjs'], (error, out) =>
      console.log(error?.code, out.trim(), process.hrtime.bigint() > 0n));
  `,
} satisfies ParityCase;
