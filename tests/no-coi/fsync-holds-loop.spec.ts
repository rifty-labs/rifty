import {
  type NodeFileOutcome,
  type NodeFileProgram,
  runNodeFileOracle,
} from '../browser-unit/fixtures/node-file-programs.ts';
import { expect, test } from './fixtures/test.ts';

// A program waiting for its bytes to be durable stays alive until it is answered (Node: the request is
// in its pool). The SDK's OPFS is the replica: its answer comes at once and the bytes go in the next
// spaced batch (ADR-0682), so here every form answers in Node's order and the program lives to its end.
// A wait the store answers later (the `files` layout) holds the loop: fs-fsync-hold.fault.test.ts; this
// row held it before ADR-0682 (0 of 8 runs finished without the hold).

const root = process.cwd().replaceAll('\\', '/');
const REPEATS = 2;

/** 15 files: open, write, `wait`, close; each step printed. */
const files = (wait: string): string => `
const fs = require('node:fs');
(async () => {
  for (let i = 0; i < 15; i++) {
    const handle = await fs.promises.open('f' + i, 'w');
    await handle.write('x'.repeat(1000));
    ${wait}
    console.log(i);
    await handle.close();
  }
  console.log('end');
})();
`;
const callback = (name: string): string =>
  `await new Promise((done, fail) => fs.${name}(handle.fd, (e) => (e ? fail(e) : done())));`;
const program = (
  name: string,
  main: string,
  more: Record<string, string> = {},
): NodeFileProgram => ({ name, files: { 'main.js': main, ...more }, argv: ['main.js'] });

const programs: NodeFileProgram[] = [
  program('FileHandle.sync', files('await handle.sync();')),
  program('FileHandle.datasync', files('await handle.datasync();')),
  program('fs.fsync', files(callback('fsync'))),
  program('fs.fdatasync', files(callback('fdatasync'))),
  program(
    'WriteStream flush',
    `
const fs = require('node:fs');
const next = (i) => {
  if (i === 15) return console.log('end');
  fs.createWriteStream('s' + i, { flush: true })
    .on('close', () => {
      console.log(i);
      next(i + 1);
    })
    .end('x'.repeat(1000));
};
next(0);
`,
  ),
  // In a Worker of its own it blocks on its owner's answer.
  program(
    'a child waits',
    `
require('node:child_process')
  .fork('./child.js')
  .on('close', (code, signal) => console.log('child', code, signal));
`,
    { 'child.js': files('await handle.sync();') },
  ),
  // The end lets go of the wait: its own status, and the next program runs in the same realm.
  program(
    'exit during the wait',
    `
const fs = require('node:fs');
const fd = fs.openSync('big', 'w');
fs.writeSync(fd, Buffer.alloc(8 * 1024 * 1024, 1));
fs.fsync(fd, () => {});
setTimeout(() => process.exit(3), 5);
`,
  ),
];

test('a program waiting for fsync on OPFS lives until it is answered (no-COI SDK)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const expected = await Promise.all(
    programs.map(async (one) => {
      const { exitCode, stdout, stderr } = await runNodeFileOracle(one);
      return { exitCode, stdout, stderr };
    }),
  );
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, programs, repeats }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js', // a Node child needs it
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const rows: (NodeFileOutcome & { name: string })[] = [];
      for (let k = 0; k < repeats; k++)
        for (const [index, one] of programs.entries()) {
          const dir = `/p${index}-${k}`;
          for (const [path, content] of Object.entries(one.files))
            await sandbox.fs.writeFile(`${dir}/${path}`, content);
          const { exitCode, stdout, stderr } = await sandbox
            .project({ root: dir })
            .run(`node ${one.argv.join(' ')}`).completion;
          rows.push({ name: one.name, exitCode, stdout, stderr });
        }
      return rows;
    },
    { root, programs, repeats: REPEATS },
  );
  expect(observed).toEqual(
    Array.from({ length: REPEATS }, () =>
      programs.map((one, index) => ({ name: one.name, ...expected[index] })),
    ).flat(),
  );
});
