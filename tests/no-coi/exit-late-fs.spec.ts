import {
  type NodeFileProgram,
  runNodeFileOracle,
} from '../browser-unit/fixtures/node-file-programs.ts';
import { expect, test } from './fixtures/test.ts';

// The no-COI SDK runs one Node program after another in one realm. What a program asked of `fs` in a
// job of its `'exit'` listener, or of `exit()` itself, came after its end had joined the pool: Node ends
// without waiting for it. It must not wait for the next program either: its relative path was taken from
// that program's directory, whose files it overwrote and deleted.

const root = process.cwd().replaceAll('\\', '/');
const calls = {
  writeFile: "fs.writeFile('data.txt', 'FROM A', late)",
  unlink: "fs.unlink('data.txt', late)",
  'write(fd)': "fs.write(fd, 'FROM A', 0, late)",
};
const ends = {
  'its own end': '',
  'process.exit': 'process.exit(0);',
  // The call queued behind the job that exits.
  'process.exit in a job':
    'Promise.resolve().then(() => process.exit(0)); Promise.resolve().then(() => { CALL; });',
  'a fatal error': "throw new Error('fatal');",
};

/** A's call, some promise jobs after its `'exit'` listener. */
const first = (call: string, end: string): string => `
const fs = require('node:fs');
fs.writeFileSync('own.txt', 'A own');
const fd = fs.openSync('own.txt', 'r+');
const late = () => console.log('late');
process.on('exit', async () => { for (let i = 0; i < 10; i++) await null; ${call}; });
${end.replace('CALL', call)}`;
/** B: its own file, a turn of the loop, and what it has at its end. */
const second = (end: string): string => `
const fs = require('node:fs');
fs.writeFileSync('data.txt', 'B data');
setTimeout(() => { ${end} }, 5);`;

const cases = Object.entries(calls).flatMap(([call, source]) =>
  Object.entries(ends).flatMap(([end, code]) =>
    ['', 'process.exit(0);'].map((next) => ({
      name: `${call}, ${end}, then ${next === '' ? 'a natural end' : 'process.exit'}`,
      first: first(source, code),
      second: second(next),
    })),
  ),
);

test('what an ended program asked of fs reaches no file of the next one (no-COI SDK)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Node: the next program is another process; its file is its own.
  const node: NodeFileProgram = {
    name: 'two programs',
    files: {
      'a/main.js': first(calls.writeFile, ''),
      'b/main.js': second(''),
      'run.js': `
const { execFileSync } = require('node:child_process');
for (const cwd of ['a', 'b']) process.stdout.write(execFileSync(process.execPath, ['main.js'], { cwd }));
console.log(require('node:fs').readFileSync('b/data.txt', 'utf8'));`,
    },
    argv: ['run.js'],
  };
  expect((await runNodeFileOracle(node)).stdout).toBe('B data\n');

  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, cases, direct, binSources, next }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const read = async (path: string): Promise<string> => {
        try {
          return await sandbox.fs.readFile(path, 'utf8');
        } catch {
          return 'absent';
        }
      };
      const run = async (dir: string, source: string) => {
        await sandbox.fs.writeFile(`${dir}/main.js`, source);
        return sandbox.project({ root: dir }).run('node main.js').completion;
      };
      const rows = [];
      for (const [index, one] of cases.entries()) {
        const [a, b] = [`/c${index}/a`, `/c${index}/b`];
        const firstRun = await run(a, one.first);
        const left = [await read(`${a}/own.txt`), await read(`${a}/data.txt`)];
        const secondRun = await run(b, one.second);
        rows.push({
          name: one.name,
          b: await read(`${b}/data.txt`),
          aLater: [await read(`${a}/own.txt`), await read(`${a}/data.txt`)].join() !== left.join(),
          output: firstRun.stdout + secondRun.stdout + secondRun.stderr,
          exitCodes: [firstRun.exitCode, secondRun.exitCode],
        });
      }
      await run('/direct', direct);
      // An installed bin runs in the same realm.
      const bins: Record<string, unknown> = {};
      for (const [index, [name, source]] of Object.entries(binSources).entries()) {
        const cwd = `/bin${index}/a`;
        const binPath = `${cwd}/node_modules/.bin/late`;
        await sandbox.fs.writeFile(`${cwd}/late.cjs`, source);
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../late.cjs');\n");
        await sandbox.toolchain.runBin({ cwd, binPath, args: [] }).catch(() => {});
        await run(`/bin${index}/b`, next);
        bins[name] = await read(`/bin${index}/b/data.txt`);
      }
      return {
        rows,
        direct: await read('/direct/data.txt'),
        bins,
      };
    },
    {
      root,
      cases,
      binSources: Object.fromEntries(
        Object.entries(ends).map(([end, code]) => [end, first(calls.writeFile, code)]),
      ),
      next: second(''),
      direct: `process.on('exit', () => require('node:fs').writeFile('data.txt', 'FROM A', () => {}));`,
    },
  );
  expect(observed.rows).toEqual(
    cases.map(({ name }) => ({
      name,
      b: 'B data',
      aLater: false,
      output: '',
      exitCodes: [name.includes('fatal') ? 1 : 0, 0],
    })),
  );
  // From the listener itself the call is submitted before the end joins the pool.
  expect(observed.direct).toBe('FROM A');
  expect(observed.bins).toEqual(
    Object.fromEntries(Object.keys(ends).map((end) => [end, 'B data'])),
  );
});
