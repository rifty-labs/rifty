import { syncChildCase } from '../../src/sync-child-case.ts';

/** `argument-read-once` of the blocking forms. */
export default syncChildCase(
  `
const cp = require('node:child_process');
const row = (name, run) => {
  let read = 0;
  const x = { toString: () => String(++read) };
  try {
    const out = run(x);
    console.log(name, read, JSON.stringify(String(out.stdout ?? out)), out.error?.code);
  } catch (e) {
    console.log(name, read, e.name, e.code, e.message);
  }
};
row('spawnSync node', (x) => cp.spawnSync('node', ['-p', x]));
row('spawnSync execPath', (x) => cp.spawnSync(process.execPath, ['-p', x]));
row('spawnSync command', (x) => cp.spawnSync('echo', [x]));
row('spawnSync shell', (x) => cp.spawnSync('echo', [x], { shell: true }));
row('spawnSync missing', (x) => cp.spawnSync('nope-cmd', [x]));
row('execFileSync node', (x) => cp.execFileSync('node', ['-p', x]));
row('execFileSync command', (x) => cp.execFileSync('echo', [x]));
row('execFileSync fails', (x) => cp.execFileSync('false', [x]));
row('execFileSync missing', (x) => cp.execFileSync('nope-cmd', [x]));
`,
  { expectedPhysicalWorkers: 4 },
);
