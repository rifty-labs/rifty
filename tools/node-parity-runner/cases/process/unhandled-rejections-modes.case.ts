import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/** `--unhandled-rejections`: what each mode asks, warns and ends with, on the line and in
 * `NODE_OPTIONS`. A main that fails ends the program in every mode. */
export default {
  setup: {
    files: {
      'project/plain.cjs': `process.on('exit', (code) => console.log('exit', code));
Promise.reject(new TypeError('boom')); Promise.reject(7);
setTimeout(() => console.log('end', process.exitCode), 20);`,
      'project/hook.cjs': `process.on('exit', (code) => console.log('exit', code));
process.on('unhandledRejection', (reason) => console.log('hook', reason.message));
Promise.reject(new TypeError('boom'));
setTimeout(() => console.log('end', process.exitCode), 20);`,
      'project/both.cjs': `process.on('exit', (code) => console.log('exit', code));
process.on('uncaughtException', (error, origin) => console.log('uncaught', error.code, error.message, origin));
if (process.argv[2]) process.on('unhandledRejection', () => { console.log('hook'); throw new Error('of the hook'); });
Promise.reject(new TypeError('boom'));
setTimeout(() => console.log('end', process.exitCode), 20);`,
      // Asked by the program's own printer: an error's stack or a value's text, then the warning.
      'project/own.cjs': `process.on('uncaughtException', () => {});
process.emitWarning = (warning, type) => console.log(typeof warning, type, String(warning.stack ?? warning).split('\\n')[0], warning.message);
for (const reason of [new Error('x'), { a: 1 }, { __proto__: null, stack: 'its own' }, Symbol('s')]) Promise.reject(reason);`,
      'project/main.mjs': "await Promise.reject(new Error('main'));",
    },
  },
  cwd: '/project',
  code: `${RUN_NODE}
(async () => {
  // Without the place above an error (compat process.md "Fatal error stderr bytes").
  const show = (text) => {
    const lines = report(text);
    const caret = lines.findIndex((line) => /^ *\\^$/.test(line));
    return caret < 0 ? lines : lines.toSpliced(caret - 2, 3);
  };
  for (const mode of ['strict', 'warn', 'none', 'warn-with-error-code', 'throw'])
    for (const line of [['plain.cjs'], ['hook.cjs'], ['both.cjs'], ['both.cjs', 'hook'], ['own.cjs'], ['main.mjs']])
      await run(['--unhandled-rejections=' + mode, ...line], { show });
  await run(['--unhandled-rejections', 'none', '--unhandled-rejections=strict', 'hook.cjs'], { show });
  await run(['hook.cjs'], { show, env: { NODE_OPTIONS: '--unhandled-rejections=strict' } });
  await run(['--unhandled-rejections=none', 'hook.cjs'], { show, env: { NODE_OPTIONS: '--unhandled-rejections=strict' } });
  await run(['--unhandled-rejections=none', '-p', 'Promise.reject(5); 1'], { show });
  await run(['--unhandled-rejections=none', '--input-type=module', '-e', 'await Promise.reject(new Error("main"))'], { show });
  await run(['--unhandled-rejections=warn-with-error-codes', 'plain.cjs'], { show });
  // Node reads each source for itself: a bad value stays bad under a good one.
  await run(['--unhandled-rejections=none', 'plain.cjs'], { show, env: { NODE_OPTIONS: '--unhandled-rejections=bad' } });
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 36,
} satisfies ParityCase;
