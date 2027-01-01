import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A program's own `TextDecoder.prototype.decode` is asked for the text of the ES modules it imports
 * after, and of theirs; put back, it is no more.
 */
// A process of its own: the whole realm's decoder is replaced.
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  cwd: '/project',
  setup: {
    files: {
      'project/package.json': '{}',
      'project/a.mjs': 'const a = 1;\nexport { a as x };\n',
      'project/b.mjs': "export * from './c.mjs';\n",
      'project/c.mjs': 'const a = 1;\nexport { a as x };\n',
      'project/main.mjs': `
const { decode } = TextDecoder.prototype;
const names = async (file) => console.log(file, Object.keys(await import(file)).join());
TextDecoder.prototype.decode = function (...args) {
  return decode.apply(this, args).replace('a as x', 'a as y');
};
await names('./a.mjs');
await names('./b.mjs');
TextDecoder.prototype.decode = decode;
await names('./a.mjs?again');
`,
    },
  },
  code: `${RUN_NODE}run(['main.mjs']);`,
} satisfies ParityCase;
