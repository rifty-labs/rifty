import type { ParityCase } from '../../src/types.ts';

const PROGRAM = `
const fs = require('node:fs');
process.removeAllListeners('warning');
process.on('warning', (w) => console.log('warning', w.name, w.code, w.message));
fs.Stats.prototype.constructor.call({}, 7);
console.log('its constructor tells nothing');
const s = Object.create(fs.Stats.prototype);
fs.Stats.call(s, 7);
console.log(s.dev, new fs.Stats(7, 0o100000).isFile());
`;

/** `fs.Stats()` warns, once. */
const c: ParityCase = {
  // The guest's `process` is rifty's own here (the warning).
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: 1,
  nodeCliEval: { sequential: [{ label: 'stats', nodeArgv: ['-e', PROGRAM] }] },
};

export default c;
