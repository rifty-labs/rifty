import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

/**
 * `node -p` prints its value with the global console's `log` as it stands then (Node v24.16.0
 * `internal/process/execution`), so its colours are stdout's `'auto'` decision, the env read when
 * it prints, inside its groups, through a program's own `console.log` (read once the script has run). Pipes here: FORCE_COLOR set by the program decides. `node-cli-eval`: rifty's
 * physical node entry, whose global console (`installConsole`) the last row reads.
 */
const print = (label: string, source: string): NodeCliEvalInvocation => ({
  label,
  nodeArgv: ['-p', source],
});

const sequential: readonly NodeCliEvalInvocation[] = [
  print('plain', "({ a: 1, s: 'x' })"),
  print('forced', "process.env.FORCE_COLOR = '1'; ({ a: 1, s: 'x', l: [null, true] })"),
  print('forced-zero', "process.env.FORCE_COLOR = '0'; ({ a: 1 })"),
  print('forced-string', "process.env.FORCE_COLOR = '1'; 'str'"),
  print('forced-number', "process.env.FORCE_COLOR = '3'; 200"),
  print('forced-promise', "process.env.FORCE_COLOR = '1'; Promise.resolve({ a: 1 })"),
  print('forced-pending', "process.env.FORCE_COLOR = '1'; new Promise(() => {})"),
  print('forced-later', "setTimeout(() => { process.env.FORCE_COLOR = '1'; }); [1]"),
  // Through the global console's `log` as it stands when printing: its group, a program's own.
  print('group', "process.env.FORCE_COLOR = '1'; console.group('g'); ({ a: 1 })"),
  print('group-promise', "console.group(); Promise.resolve('p')"),
  print(
    'replaced-log',
    "console.log = (...a) => process.stdout.write('hook ' + JSON.stringify(a) + '\\n'); 42",
  ),
  // `log` is read once the script has run, and called with no receiver.
  print('late-replace', 'setImmediate(() => { console.log = () => {}; }); 42'),
  print(
    'receiver',
    "console.log = function (x) { 'use strict'; process.stdout.write(String(this === undefined) + ' ' + x + '\\n'); }; 42",
  ),
  // One string: the console's fast path decides no colour (no FORCE_COLOR beside NO_COLOR warning).
  print('string-no-decision', "process.env.FORCE_COLOR = '1'; process.env.NO_COLOR = '1'; 'str'"),
  // The global console of a node child: printf, then colours by the env at each call. Stderr last:
  // two pipes, read in the order written only so (`NodeCliEvalInvocation`).
  {
    label: 'global-console',
    nodeArgv: [
      '-e',
      "console.log('%s is %d', 'x', 5, { a: 1 }); process.env.FORCE_COLOR = '1'; console.log('%s is %d', 'x', 5, { a: 1 }); console.table([{ a: 1 }]); console.error([true]);",
    ],
  },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
