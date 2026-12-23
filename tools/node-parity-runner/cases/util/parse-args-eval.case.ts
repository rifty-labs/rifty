import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

// Under `-e`/`-p` argv has no script: `parseArgs()` reads it from index 1.
const program =
  "JSON.stringify(require('node:util').parseArgs({ allowPositionals: true, strict: false }))";
const sequential: readonly NodeCliEvalInvocation[] = [
  { label: 'print', nodeArgv: ['-p', program, 'one', 'two'] },
  { label: 'eval', nodeArgv: ['-e', `console.log(${program})`, '--', 'one', '--flag=2'] },
  // A file child of an `-e` parent has a script in its own argv.
  {
    label: 'child of eval',
    nodeArgv: [
      '-e',
      "require('node:child_process').spawn('node', ['child.cjs', 'one', '--flag=2']).stdout.on('data', (data) => console.log(String(data)))",
    ],
  },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/project',
  // At entry and in a promise continuation, where a same-realm child is not the active process.
  setup: {
    files: {
      'project/child.cjs': `(async () => {
        const entry = ${program};
        await 0;
        console.log(entry, ${program});
      })()`,
    },
  },
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
