import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `node main.js` of a CommonJS file: `Module._load` runs it, `import` of it from inside sees its names. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  cwd: '/project',
  setup: {
    files: {
      'project/throws.js':
        "process.on('uncaughtException', (e) => console.log(e.message)); process.on('exit', (c) => console.log('exit', c)); process.nextTick(() => console.log('tick')); throw new Error('boom');",
      'project/uncaught.js':
        "process.on('exit', (c) => console.log('exit', c)); module.exports = require('./dep'); throw new Error('boom');",
      'project/dep.js': 'console.log(module.parent.id, module.parent === require.main);',
      'project/self.js': `
exports.early = 1;
const names = (label) => (n) => console.log(label, Object.keys(n).sort().join(), n.early, n.late, n.default === exports);
import(__filename).then(names('itself'));
import('./back.mjs').then((n) => console.log('back', n.early, n.late, n.same(exports)));
process.nextTick(() => console.log('tick'));
console.log(module.parent, module.id, require.main === module);
exports.late = 2;
setTimeout(() => import('./self.js').then(names('later')), 20);`,
      'project/back.mjs':
        "import main, { early, late } from './self.js'; export { early, late }; export const same = (e) => main === e;",
    },
  },
  code: `${RUN_NODE}
const show = (text) => clean(text).split('\\n').filter((line) => /^\\w*Error/.test(line));
(async () => {
  for (const file of ['throws.js', 'uncaught.js', 'self.js']) await run([file], { show });
})();
`,
} satisfies ParityCase;
