import { readFileSync } from 'node:fs';
import type { SandboxCommandRun, ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// ADR-0418, corrected 2026-12-27: the page reads and writes files while a project command runs.

const program = readFileSync(new URL('./fixtures/beside.cjs', import.meta.url), 'utf8');

interface Seen {
  readonly sandbox: ToolchainSandbox;
  kind(error: unknown): string | undefined;
  /** The program in `mode`, once it waits for the page. */
  start(mode: string, readonlyPaths?: readonly string[]): Promise<SandboxCommandRun>;
}

async function open(
  page: Page,
  storage: { persistence: string; namespace?: string } = { persistence: 'ephemeral' },
): Promise<void> {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, program, storage }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await sdk.createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      await sandbox.fs.writeFile('/app/beside.cjs', program);
      await sandbox.fs.writeFile('/app/mod.cjs', "module.exports = 'one';");
      await sandbox.fs.writeFile('/app/locked/a.txt', 'a');
      const start: Seen['start'] = (mode, readonlyPaths = []) =>
        new Promise((resolve, reject) => {
          const run = sandbox
            .project({ root: '/app', readonlyPaths })
            .run(`node beside.cjs ${mode}`);
          run.onOutput(({ chunk }) => {
            if (chunk.includes('step 1')) resolve(run);
          });
          run.completion.then((end) => reject(new Error(JSON.stringify(end))));
        });
      const seen: Seen = { sandbox, kind: sdk.sandboxErrorKind, start };
      Object.assign(globalThis, { seen });
    },
    { root: process.cwd().replaceAll('\\', '/'), program, storage },
  );
}

test("no-COI: the page's writes beside a command are not the command's", async ({ page }) => {
  await open(page);
  const value = await page.evaluate(async () => {
    const { sandbox, kind, start } = Reflect.get(globalThis, 'seen') as Seen;
    const how = (call: Promise<unknown>) =>
      call.then(
        () => 'done',
        (error: { code?: string }) => kind(error) ?? error.code,
      );
    const run = await start('edits', ['locked']);
    const open = sandbox.project({ root: '/app' });
    const closed = sandbox.project({ root: '/app', readonlyPaths: ['locked'] });
    const calls = {
      // Both ways, side by side.
      writes: await Promise.all([
        how(sandbox.fs.writeFile('/app/mod.cjs', "module.exports = 'two';")),
        how(sandbox.fs.writeFile('/app/locked/host.txt', 'host')),
        how(open.fs.writeFile('src/a.txt', 'a')),
        how(open.fs.writeFile('locked/b.txt', 'b')),
        how(closed.fs.writeFile('src/c.txt', 'c')),
      ]),
      refused: await how(closed.fs.writeFile('locked/no.txt', '')),
      names: (await open.fs.readdir('locked')).map(({ name }) => name).sort(),
      flush: await sandbox.fs.flush(),
      eval: (await sandbox.runtime.eval('1')).error?.name,
      startBin: await how(
        sandbox.toolchain.startBin({
          cwd: '/app',
          binPath: '/app/node_modules/.bin/none',
          args: [],
          port: 5299,
        }),
      ),
      install: await how(sandbox.toolchain.install({ cwd: '/app', registryUrl: '/none' })),
      run: kind((await open.run('echo no').completion).error),
    };
    // A directory: the call has no answer of its own, and the program must not get it.
    const told = new Promise<string>((resolve) => {
      sandbox.runtime.on((event) => {
        if (event.type === 'stderr') resolve(event.chunk);
      });
    });
    sandbox.runtime.writeFile('/app/locked', 'text');
    const failed = await told;
    sandbox.runtime.writeFile('/app/step', '1');
    const end = await run.completion;
    const next = await open.run('node -p "require(\'./mod.cjs\')"').completion;
    sandbox.dispose();
    return { calls, failed, end, next: next.stdout };
  });
  expect(value.calls).toEqual({
    writes: ['done', 'done', 'done', 'done', 'done'],
    refused: 'EROFS',
    names: ['a.txt', 'b.txt', 'host.txt'],
    flush: { applied: 'yes', persistence: 'memory' },
    eval: 'SandboxToolchainBusyError',
    startBin: 'busy',
    install: 'busy',
    run: 'busy',
  });
  expect(value.failed).toMatch(/^runtime\.writeFile: VfsError: EISDIR.*\/app\/locked/);
  expect(value.end).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stderr: '',
    worker: 'retained',
    // It wrote nothing.
    effects: { applied: 'no' },
  });
  // As Node: `require` keeps what it loaded.
  expect(JSON.parse(value.end.stdout.replace('step 1\n', ''))).toEqual({
    kept: true,
    disk: "module.exports = 'two';",
    host: 'host',
    locked: 'EROFS',
  });
  expect(value.next).toBe('two\n');
});

test('no-COI: a file the page and a running program both write is whole, one of the two', async ({
  page,
}) => {
  await open(page);
  const { kinds, end } = await page.evaluate(async () => {
    const { sandbox, start } = Reflect.get(globalThis, 'seen') as Seen;
    const run = await start('race');
    const { fs } = sandbox.project({ root: '/app' });
    const seen = new Set<string>();
    // Both writers must show up among the reads.
    while (seen.size < 2) {
      await Promise.all([
        sandbox.fs.writeFile('/app/shared.txt', 'h'.repeat(100_000)),
        fs.writeFile('shared.txt', 'h'.repeat(100_000)),
      ]);
      for (let reads = 0; reads < 20; reads += 1) {
        const text = await fs.readFile('shared.txt', 'utf8');
        const [letter = ''] = text;
        const whole = text === letter.repeat(letter === 'h' ? 100_000 : 200_000);
        seen.add(whole ? letter : `mixed ${text.length}`);
      }
    }
    await fs.writeFile('step', '1');
    const { exitCode, stderr } = await run.completion;
    sandbox.dispose();
    return { kinds: [...seen].sort(), end: { exitCode, stderr } };
  });
  expect(kinds).toEqual(['h', 'p']);
  expect(end).toEqual({ exitCode: 0, stderr: '' });
});

test("no-COI: the page's writes beside a command outlive a forced Stop in memory", async ({
  page,
}) => {
  await open(page);
  const value = await page.evaluate(async () => {
    const { sandbox, start } = Reflect.get(globalThis, 'seen') as Seen;
    const project = sandbox.project({ root: '/app' });
    const { fs } = project;
    for (const name of ['old', 'kept', 'new/a.txt', 'renamed']) await fs.writeFile(name, 'first');
    await project.run(`node -e "fs.symlinkSync('kept', 'link')"`).completion;
    const run = await start('stuck');
    await sandbox.fs.writeFile('/app/raw.txt', 'raw');
    await fs.writeFile('project.txt', 'project');
    await fs.writeFile('old/a.txt', 'under old');
    await fs.writeFile('link/a.txt', 'by link');
    await fs.rename('made', 'renamed');
    const stuck = new Promise<void>((resolve) => {
      run.onOutput(({ chunk }) => {
        if (chunk.includes('stuck')) resolve();
      });
    });
    await fs.writeFile('step', '1');
    await stuck;
    const { status, worker } = await run.stop();
    const files: Record<string, string> = {};
    for (const name of ['raw.txt', 'project.txt', 'old/a.txt', 'new/a.txt', 'kept', 'renamed'])
      files[name] = await fs.readFile(name, 'utf8');
    sandbox.dispose();
    return { status, worker, files };
  });
  const files = {
    'raw.txt': 'raw',
    'project.txt': 'project',
    'old/a.txt': 'under old',
    'new/a.txt': 'by link',
    kept: 'first',
    // The program's own bytes went with it.
    renamed: 'first',
  };
  expect(value).toEqual({ status: 'cancelled', worker: 'replaced', files });
});

test('no-COI: `project.fs` follows a link, to a readonly path too', async ({ page }) => {
  await open(page);
  const value = await page.evaluate(async () => {
    const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
    const project = sandbox.project({ root: '/app' });
    const { exitCode } = await project.run(`node -e "fs.symlinkSync('locked/a.txt', 'link')"`)
      .completion;
    const closed = sandbox.project({ root: '/app', readonlyPaths: ['locked'] });
    const refused = await closed.fs.writeFile('link', 'no').then(
      () => 'done',
      (error: { code?: string }) => error.code,
    );
    const before = await closed.fs.readFile('link', 'utf8');
    await project.fs.writeFile('link', 'b');
    const after = await sandbox.fs.readFile('/app/locked/a.txt', 'utf8');
    sandbox.dispose();
    return { exitCode, refused, before, after };
  });
  expect(value).toEqual({ exitCode: 0, refused: 'EROFS', before: 'a', after: 'b' });
});

test('no-COI: a flush beside a command is on disk when it answers', async ({ page }) => {
  const storage = { persistence: 'required', namespace: 'beside-flush' } as const;
  await open(page, storage);
  const answered = await page.evaluate(async () => {
    const { sandbox, start } = Reflect.get(globalThis, 'seen') as Seen;
    const run = await start('edits');
    let ended = false;
    void run.completion.then(() => {
      ended = true;
    });
    sandbox.runtime.writeFile('/app/kept.txt', 'kept');
    const flush = await sandbox.fs.flush();
    const report = { flush, ended };
    sandbox.dispose();
    return report;
  });
  expect(answered).toEqual({
    flush: { applied: 'yes', persistence: 'flushed' },
    ended: false,
  });
  await open(page, storage);
  const kept = await page.evaluate(async () => {
    const { sandbox } = Reflect.get(globalThis, 'seen') as Seen;
    const text = await sandbox.fs.readFile('/app/kept.txt', 'utf8');
    sandbox.dispose();
    return text;
  });
  expect(kept).toBe('kept');
});
