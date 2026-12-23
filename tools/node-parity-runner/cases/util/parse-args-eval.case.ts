import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

// Under `-e`/`-p` argv has no script: `parseArgs()` reads it from index 1.
const program =
  "JSON.stringify(require('node:util').parseArgs({ allowPositionals: true, strict: false }))";
const sequential: readonly NodeCliEvalInvocation[] = [
  { label: 'print', nodeArgv: ['-p', program, 'one', 'two'] },
  { label: 'eval', nodeArgv: ['-e', `console.log(${program})`, '--', 'one', '--flag=2'] },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
