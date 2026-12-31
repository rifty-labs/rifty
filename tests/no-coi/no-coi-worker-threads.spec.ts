import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { workerErrorInvariants } from '../browser-unit/fixtures/worker-error-programs.ts';
import { expect, test } from './fixtures/test.ts';
import {
  type ThreadProgram,
  type ThreadRun,
  threadPrograms,
} from './fixtures/worker-thread-programs.ts';

// `worker_threads.Worker` without isolation: the programs its rows with isolation run, against the
// same Node, each in one page's project after the other.

type Run = ThreadRun;

/**
 * As the rows with isolation read them: a pid is the host's own, and Node's internal frames, its
 * excerpt of the throwing line and a module's hash in a frame are not rifty's to print.
 */
const shown = (text: string, directory: string): string =>
  text
    .replaceAll(directory, '<dir>')
    .replaceAll(dirname(directory), '<up>')
    .replace(/\(node:\d+\)/g, '(node:<pid>)')
    .replace(/wasm:\/\/wasm\/[0-9a-f]+/g, 'wasm://wasm/<hash>')
    .split('\n')
    .filter((line) => !/^\s*$|^node:internal|^\s+\^+$|node:internal\/|nodejs\.internal/.test(line))
    .filter((line) => !/^\s+(?:process\.nextTick|triggerUncaughtException)\(/.test(line))
    .map((line) => line.replace(/ \{$/, ''))
    .join('\n');

async function inNode({ files, entry }: ThreadProgram): Promise<Run> {
  const directory = await mkdtemp(join(tmpdir(), 'rifty-no-coi-threads-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), content);
    }
    const child = spawn(process.execPath, entry.split(' '), {
      cwd: directory,
      env: { PATH: process.env.PATH, HOME: directory, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr'] as const)
      child[name].setEncoding('utf8').on('data', (text) => {
        out[name] += text;
      });
    const exit = await new Promise<number | null>((done) => child.on('close', done));
    return {
      exit,
      stdout: shown(out.stdout, directory),
      stderr: shown(out.stderr, directory),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function openProject(page: Page): Promise<void> {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    Reflect.set(globalThis, 'threadSandbox', sandbox);
  }, process.cwd());
}

async function inRifty(page: Page, program: ThreadProgram, limit = 40_000): Promise<Run> {
  const run = await page.evaluate(
    async ({ name, files, entry, limit }) => {
      const sandbox = Reflect.get(globalThis, 'threadSandbox');
      const root = `/threads/${name}`;
      for (const [path, content] of Object.entries(files))
        await sandbox.fs.writeFile(`${root}/${path}`, content);
      const run = sandbox.project({ root }).run(`node ${entry}`);
      const timer = setTimeout(() => void run.stop(), limit);
      const result = await run.completion;
      clearTimeout(timer);
      return {
        exit: result.status === 'exited' ? result.exitCode : result.status,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    { ...program, limit },
  );
  const root = `/threads/${program.name}`;
  return { ...run, stdout: shown(run.stdout, root), stderr: shown(run.stderr, root) };
}

test('threads run as in Node', async ({ page }) => {
  test.setTimeout(900_000);
  await openProject(page);
  for (const program of threadPrograms) {
    const node = await inNode(program);
    await test.step(program.name, async () => {
      const { declared, ...files } = program;
      const rifty = await inRifty(page, files);
      const races = workerErrorInvariants.get(program.name);
      if (races === undefined)
        expect.soft(rifty, program.name).toEqual(declared ? declared(node) : node);
      // Node's own lines come in either order there: each side keeps the row's invariant.
      else
        expect
          .soft(
            [rifty.exit, ...[node, rifty].map(({ stdout }) => races.broken(`${stdout}\n`))],
            program.name,
          )
          .toEqual([node.exit, null, null]);
      // The owner's Worker alone is left: no thread outlives its program.
      await expect
        .poll(() => page.workers().filter((w) => w.url().includes('no-coi')).length)
        .toBeLessThanOrEqual(1);
    });
  }
});
