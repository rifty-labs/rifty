import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';
import {
  type StartupProgram,
  runStartupProgramInNode,
  startupRows,
} from './fixtures/worker-stdio-exec-argv-cases.ts';

// `import.meta.main` of an eval ES module (F19) in a Chromium child realm, against live Node:
// eval Workers, nested ones and their inherited options (real Workers here, not the parity
// host's same-realm fallback), `-e`/`--eval`/stdin children.
const V = 'import.meta.main';
const W = `import { parentPort } from 'node:worker_threads'; parentPort.postMessage(${V});`;
const T = 'const n: number = 1; ';
const RUN = `const { Worker } = require('node:worker_threads');
const run = (label, source, execArgv) => new Promise((done) => {
  const w = new Worker(source, { eval: true, ...(execArgv && { execArgv }) });
  const rows = [];
  w.on('message', (m) => rows.push(JSON.stringify(m)));
  w.on('error', (e) => rows.push('error:' + e.name));
  w.on('exit', (code) => done('SX|' + label + ' ' + rows.join(' ') + ' exit:' + code));
});
const W = ${JSON.stringify(W)}; const T = ${JSON.stringify(T)};
`;

const programs: readonly StartupProgram[] = [
  {
    name: 'eval-module-main',
    files: {
      'package.json': '{}',
      'w.mjs': W,
      'outer.cjs': `${RUN}const { parentPort } = require('node:worker_threads');
(async () => {
  for (const [label, execArgv] of [['inherited', undefined], ['process.execArgv', process.execArgv], ['empty', []]])
    parentPort.postMessage(await run(label, W, execArgv));
  parentPort.postMessage(await new Promise((done) => new Worker(require('node:path').resolve(__dirname, 'w.mjs'))
    .on('message', (m) => done('SX|file ' + m))));
})();
`,
      'main.cjs': `${RUN}const cp = require('node:child_process');
const child = (label, args, input = '') => new Promise((done) => {
  const c = cp.spawn(process.execPath, args);
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('close', (code) => done('SX|' + label + ' ' + JSON.stringify(out) + ' ' + code));
  c.stdin.on('error', () => {}).end(input);
});
const P = 'console.log(${V}); if (${V}) console.log("started");';
(async () => {
  for (const [label, source, execArgv] of [
    ['detected', W, []], ['detected typed', T + W, []], ['module', W, ['--input-type=module']],
    ['module-typescript', T + W, ['--input-type=module-typescript']], ['no-strip-types', W, ['--no-strip-types']],
  ]) console.log(await run('worker ' + label, source, execArgv));
  for (const [label, execArgv] of [['no-strip-types', ['--no-strip-types']], ['plain', []]]) {
    const outer = new Worker(require('node:path').resolve('outer.cjs'), { execArgv });
    outer.on('message', (row) => console.log(row.replace('SX|', 'SX|outer ' + label + ' > ')));
    await new Promise((done) => outer.on('exit', done));
  }
  for (const [label, flags, text] of [
    ['detected', [], 'await 1; ' + P], ['module', ['--input-type=module'], P],
    ['module-typescript', ['--input-type=module-typescript'], T + P], ['no-strip-types', ['--no-strip-types'], 'await 1; ' + P],
  ]) {
    console.log(await child('-e ' + label, [...flags, '-e', text]));
    console.log(await child('stdin ' + label, flags, text));
  }
})();
`,
    },
  },
];

test('import.meta.main of an eval ES module matches live Node (Chromium child realm)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const expected: (readonly string[])[] = [];
  for (const program of programs) {
    const oracle = await runStartupProgramInNode(program);
    expect(oracle.code, oracle.stderr).toBe(0);
    expected.push(startupRows(oracle.stdout));
  }
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-eval-module-main',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    // `node` needs the package-tree readiness stamp that an install publishes.
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const actual: (readonly string[])[] = [];
    for (const program of programs) {
      for (const [name, content] of Object.entries(program.files))
        await writeOwnerFile(page, `/scratch/${program.name}/${name}`, content);
      const run = await runOwnerCommand(page, `cd ${program.name} && node main.cjs`, 120_000);
      expect(run.timedOut, run.out).toBe(false);
      actual.push(startupRows(run.out));
    }
    expect(actual).toEqual(expected);
  } finally {
    await closeOwner(page);
  }
});
