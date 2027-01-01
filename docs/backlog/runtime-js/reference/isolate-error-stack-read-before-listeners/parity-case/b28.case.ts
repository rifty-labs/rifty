import { RUN_NODE } from '../../../../../../tools/node-parity-runner/cases/child_process/node-command-line-program.ts';
const H =
  "process.on('uncaughtException', (err) => { err.message = 'my-cli failed: ' + err.message; console.log(err.stack.split('\\n')[0]); console.log(String(err)); process.exit(3); });\n";
const progs = {
  exitMsg:
    "const e = new Error('initial'); process.on('exit', () => { e.message = 'updated'; }); throw e;",
  getter:
    "const e = new Error('x'); Object.defineProperty(e, 'stack', { configurable: true, get() { process.exitCode = 42; console.log('stack getter ran'); return 'S'; } }); process.on('uncaughtException', () => { console.log('handled'); }); throw e;",
  prefixTop: `${H}throw new Error('initial');`,
  prefixFn: `${H}function f() { throw new Error('initial'); }\nf();`,
  control: "throw new Error('plain');",
};
const files: Record<string, string> = {};
for (const [k, v] of Object.entries(progs)) {
  files[`project/${k}.mjs`] = v;
  files[`project/${k}.cjs`] = v;
}
files['project/prefixAwait.mjs'] = `${H}await Promise.reject(new Error('initial'));`;
files['project/prefixAwait.cjs'] =
  `${H}(async () => { await Promise.reject(new Error('initial')); })();`;
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 12,
  cwd: '/project',
  setup: { files },
  code: `${RUN_NODE}\nconst show = (t) => clean(t).split('\\n').filter((l) => !/^\\s+at /.test(l)).join('|');\n(async () => { for (const f of ${JSON.stringify(
    Object.keys(files)
      .map((f) => f.slice(8))
      .sort(),
  )}) await run([f], { show }); })();\n`,
};
