import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from './fixtures/test.ts';

// Node ends a program when its work ends, whatever the time: no command and no bin has a deadline.

const root = process.cwd().replaceAll('\\', '/');

/** Works for `ms`, then writes a file. `jump`: the clock it runs by leaps past 600 s meanwhile. */
const works = (name: string, ms: number, jump = false) => `
const fs = require('node:fs');
let ticks = 0;
const timer = setInterval(() => ticks++, 100);
${jump ? 'const now = performance.now.bind(performance); setTimeout(() => { performance.now = () => now() + 700_000; }, 50);' : ''}
setTimeout(() => {
  clearInterval(timer);
  fs.writeFileSync('${name}.txt', 'made by ${name}');
  console.log('${name} done', ticks > 1);
}, ${ms});`;

const files = {
  'long.cjs': works('long', 35_000),
  'jump.cjs': works('jump', 1_000, true),
  'node_modules/tool/cli.cjs': `#!/usr/bin/env node\n${works('tool', 1_000, true)}`,
  'node_modules/.bin/tool': `#!/usr/bin/env node\nimport('../tool/cli.cjs');\n`,
  'node_modules/slow/cli.cjs': `#!/usr/bin/env node\n${works('slow', 35_000)}`,
  'node_modules/.bin/slow': `#!/usr/bin/env node\nimport('../slow/cli.cjs');\n`,
};

/** `[status, stdout, the file]` of each on live Node. */
async function onNode(): Promise<unknown> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-long-'));
  try {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), body);
    }
    const run = async (entry: string, made: string) => {
      const child = spawn(process.execPath, [entry], {
        cwd,
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { PATH: process.env.PATH, HOME: cwd },
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      const status = await new Promise((done) => child.on('close', done));
      return [status, out, await readFile(join(cwd, made), 'utf8')];
    };
    const [long, jump, tool, slow] = await Promise.all([
      run('long.cjs', 'long.txt'),
      run('jump.cjs', 'jump.txt'),
      run('node_modules/tool/cli.cjs', 'tool.txt'),
      run('node_modules/slow/cli.cjs', 'slow.txt'),
    ]);
    return { long, jump, tool, slow };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test('a program ends when its work does: 35 s of it, and a clock 700 s later', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const [node, rifty] = await Promise.all([
    onNode(),
    page.evaluate(
      async ({ root, files }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const open = async () => {
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            storage: { persistence: 'ephemeral' },
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          const project = sandbox.project({ root: '/app' });
          for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
          return { sandbox, project };
        };
        const command = async (line: string, made: string) => {
          const { sandbox, project } = await open();
          const end = await project.run(line).completion;
          const file = await project.fs.readFile(made, 'utf8').catch((e: Error) => e.message);
          sandbox.dispose();
          return [end.exitCode ?? end.error?.message, end.stdout, file];
        };
        const bin = async (name: string) => {
          const { sandbox, project } = await open();
          let out = '';
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stdout') out += event.chunk;
          });
          const status = await sandbox.toolchain
            .runBin({ cwd: '/app', binPath: `/app/node_modules/.bin/${name}`, args: [] })
            .then(
              (end: { exitCode: number }) => end.exitCode,
              (error: Error) => error.message,
            );
          const file = await project.fs
            .readFile(`${name}.txt`, 'utf8')
            .catch((e: Error) => e.message);
          sandbox.dispose();
          return [status, out, file];
        };
        // The long ones are not waited for alone.
        const [long, jump, tool, slow] = await Promise.all([
          command('node long.cjs', 'long.txt'),
          command('node jump.cjs', 'jump.txt'),
          bin('tool'),
          bin('slow'),
        ]);
        return { long, jump, tool, slow };
      },
      { root, files },
    ),
  ]);
  expect(rifty).toEqual(node);
  expect(rifty.long).toEqual([0, 'long done true\n', 'made by long']);
  expect(rifty.slow).toEqual([0, 'slow done true\n', 'made by slow']);
});
