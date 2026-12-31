import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

/**
 * require-in-the-middle 8.0.1 as published replaces only `Module.prototype.require`: `node -e`'s
 * builtin globals load through it (Node: a dummy module's `require`), as the source's own `require` does.
 * Fixture `fixtures/npm/module-hooks` (F12).
 */
const tag = '(exports, name) => Object.assign(Object.create(exports), { hookedAs: name })';
const hook = (names: string) =>
  `const { Hook } = require('require-in-the-middle'); new Hook([${names}], ${tag});`;
const sequential: readonly NodeCliEvalInvocation[] = [
  {
    label: 'builtin globals',
    nodeArgv: [
      '-e',
      `${hook("'os', 'path'")} console.log(path.hookedAs, os.hookedAs, typeof path.join, typeof os.EOL)`,
    ],
  },
  {
    label: "the source's require",
    nodeArgv: ['-e', `${hook("'util'")} console.log(require('util').hookedAs)`],
  },
];

const tree = npmTreeFiles(new URL('../../fixtures/npm/module-hooks/', import.meta.url), 'v1');
const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/project',
  setup: {
    files: Object.fromEntries(
      Object.entries(tree).map(([path, text]) => [`project/${path}`, text]),
    ),
  },
  // The runs' JSON results: each its stdout.
  expected: /"stdout": "path os function string\\n"[\s\S]*"stdout": "util\\n"/,
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
