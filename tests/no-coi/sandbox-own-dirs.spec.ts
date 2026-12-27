import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootOwner, closeOwner, execLine, writeOwnerFile } from '../browser-unit/fixtures.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const coiPort = process.env.RIFTY_NO_COI_ORACLE_PORT ?? '5412';

/** What a program does before anything else ran: its own directory and the temp one are there. */
const FIRST_PROGRAM = `
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
fs.writeFileSync('first.txt', 'first');
fs.mkdirSync('a/b', { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
fs.writeFileSync(path.join(temp, 'in'), 'temp');
const own = fs.readdirSync(process.cwd()).filter((name) => name !== 'program.cjs');
console.log(own.join() + ' ' + fs.readFileSync(path.join(temp, 'in'), 'utf8') + ' ' + (path.dirname(temp) === os.tmpdir()));
`;

async function inNode(source: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'own-dirs-'));
  try {
    const { stdout, stderr } = spawnSync(process.execPath, ['-e', source], {
      cwd,
      encoding: 'utf8',
    });
    expect(stderr).toBe('');
    return stdout;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

interface Opened {
  readonly backend: string;
  /** Before any program: what the sandbox said and what its root holds. */
  readonly opening: string;
  readonly entries: readonly string[];
  readonly output: string;
  readonly run: string | null;
}

/** One lifetime of a sandbox: `program` is its first `runtime.eval`; then, by `project.run`, `command`. */
function open(
  page: Page,
  input: {
    readonly tier: 'coi' | 'no-coi';
    readonly namespace?: string;
    readonly program: string;
    readonly command?: string;
  },
): Promise<Opened> {
  return page.evaluate(
    async ({ root, tier, namespace, program, command }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      let output = '';
      const collect = (event: { type: string; chunk?: string }) => {
        if (event.type === 'stdout' || event.type === 'stderr') output += event.chunk;
      };
      const opening = createSandbox(
        tier === 'coi'
          ? {
              skipServiceWorker: true,
              workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
            }
          : {
              requireCrossOriginIsolation: false,
              skipServiceWorker: true,
              ...(namespace && { storage: { namespace, persistence: 'required' } }),
              toolchain: {
                workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
              },
            },
      );
      opening.runtime.on(collect);
      const sandbox = await opening;
      try {
        const entries = (await sandbox.fs.readdir('/')).map((e: { name: string }) => e.name);
        const said = output;
        output = '';
        await sandbox.runtime.eval(program);
        const evaluated = output;
        let run: string | null = null;
        if (command !== undefined) {
          await sandbox.fs.writeFile('/app/program.cjs', command);
          const outcome = await sandbox.project({ root: '/app' }).run('node program.cjs')
            .completion;
          run = outcome.stdout + outcome.stderr;
        }
        await sandbox.fs.flush();
        return {
          backend: sandbox.vfs.backend,
          opening: said,
          entries: entries.sort(),
          output: evaluated,
          run,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, ...input },
  );
}

test('the first program of a no-COI sandbox has its directory and a temp one', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const opened = await open(page, {
    tier: 'no-coi',
    program: FIRST_PROGRAM,
    command: FIRST_PROGRAM,
  });
  const node = await inNode(FIRST_PROGRAM);
  expect(opened).toMatchObject({ output: node, run: node, opening: '' });
  expect(opened.entries).toEqual(['tmp', 'workspace']);
});

test('the first program of a COI sandbox has its directory and a temp one', async ({ page }) => {
  await page.goto(`http://localhost:${coiPort}/unit-harness.html`);
  const opened = await open(page, { tier: 'coi', program: FIRST_PROGRAM });
  expect(opened).toMatchObject({ output: await inNode(FIRST_PROGRAM), opening: '' });
  expect(opened.entries).toEqual(['tmp', 'workspace']);
});

test('the first program of a Workbench project has its directory and a temp one', async ({
  page,
}) => {
  await page.goto(`http://localhost:${coiPort}/unit-harness.html`);
  await bootOwner(page, { workspaceId: 'own-dirs', persistence: 'ephemeral' });
  try {
    await writeOwnerFile(page, '/scratch/own/program.cjs', FIRST_PROGRAM);
    expect((await execLine(page, 'cd own && node program.cjs')).out).toBe(
      await inNode(FIRST_PROGRAM),
    );
  } finally {
    await closeOwner(page);
  }
});

test('saved directories are left as they are', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const look = `
    const fs = require('node:fs');
    console.log(JSON.stringify(['/', '/workspace', '/tmp'].map((dir) => {
      const { mode, mtimeMs } = fs.statSync(dir);
      return [dir, mode, mtimeMs, fs.readdirSync(dir)];
    })));`;
  const saved = await open(page, {
    tier: 'no-coi',
    namespace: 'own-dirs-saved',
    program: `
      const old = require('node:fs');
      for (const dir of ['/workspace', '/tmp']) {
        old.mkdirSync(dir, { recursive: true });
        old.writeFileSync(dir + '/kept.txt', 'kept');
        old.chmodSync(dir, 0o700);
        old.utimesSync(dir, 1000, 1000);
      }
      ${look}`,
  });
  expect(saved.output).toContain('kept.txt');
  const again = await open(page, {
    tier: 'no-coi',
    namespace: 'own-dirs-saved',
    program: look,
  });
  expect(again).toMatchObject({ backend: 'opfs', opening: '', output: saved.output });
});

test('a saved file in the place of /workspace is named and kept', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const namespace = 'own-dirs-file';
  await open(page, {
    tier: 'no-coi',
    namespace,
    program: `
      const fs = require('node:fs');
      fs.rmSync('/workspace', { recursive: true, force: true });
      fs.writeFileSync('/workspace', 'mine');`,
  });
  const again = await open(page, {
    tier: 'no-coi',
    namespace,
    program: `console.log(require('node:fs').readFileSync('/workspace', 'utf8'))`,
  });
  expect(again).toMatchObject({
    backend: 'opfs',
    entries: ['tmp', 'workspace'],
    output: 'mine\n',
  });
  expect(again.opening).toBe('[rifty] /workspace is not a directory\n');
});

/** `HEAD` of the namespace's stored tree, as bytes on the disk; `null`: nothing was ever saved. */
const readHead = (page: Page, namespace: string): Promise<string | null> =>
  page.evaluate(async (namespace) => {
    const mount = await (await navigator.storage.getDirectory()).getDirectoryHandle(namespace);
    const replica = await mount.getDirectoryHandle('.rifty-replica-v1');
    return await replica.getFileHandle('HEAD').then(
      async (handle) => (await handle.getFile()).text(),
      () => null,
    );
  }, namespace);

for (const kind of ['new', 'damaged', 'saved without them'] as const)
  test(`opening a storage writes nothing, its directories are there: ${kind}`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const namespace = `own-dirs-${kind}`;
    if (kind === 'damaged')
      await page.evaluate(async (namespace) => {
        const origin = await navigator.storage.getDirectory();
        const mount = await origin.getDirectoryHandle(namespace, { create: true });
        const replica = await mount.getDirectoryHandle('.rifty-replica-v1', { create: true });
        const handle = await replica.getFileHandle('HEAD', { create: true });
        const writer = await handle.createWritable();
        await writer.write('DAMAGED');
        await writer.close();
      }, namespace);
    if (kind === 'saved without them')
      await open(page, {
        tier: 'no-coi',
        namespace,
        program: `
          const fs = require('node:fs');
          for (const dir of ['/workspace', '/tmp']) fs.rmSync(dir, { recursive: true });`,
      });
    const before =
      kind === 'new' ? null : kind === 'damaged' ? 'DAMAGED' : await readHead(page, namespace);
    if (kind === 'saved without them') expect(before).not.toBeNull();
    const look = `
      const fs = require('node:fs');
      console.log(['/', '/workspace', '/tmp'].map((dir) => fs.readdirSync(dir).join()).join(' '));`;
    // `open` waits for `fs.flush()`: a write the opening began would be on the disk.
    const opened = await open(page, { tier: 'no-coi', namespace, program: look });
    expect(opened.output).toBe('tmp,workspace  \n');
    expect(await readHead(page, namespace)).toBe(before);

    const wrote = `require('node:fs').writeFileSync('first.txt', 'first');${look}`;
    const saved = await open(page, { tier: 'no-coi', namespace, program: wrote });
    expect(saved.output).toBe('tmp,workspace first.txt \n');
    expect(await readHead(page, namespace)).not.toBe(before);
    const again = await open(page, { tier: 'no-coi', namespace, program: look });
    expect(again).toMatchObject({ opening: '', output: saved.output });
  });

for (const to of ['memory', 'opfs'] as const)
  test(`a restart from memory to ${to} keeps a file in the place of /workspace and a moved /tmp`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const after = await page.evaluate(
      async ({ root, to }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const origin = await navigator.storage.getDirectory();
        // A file where its directory goes: the storage does not open, until the file is gone.
        await origin.getFileHandle('own-dirs-restart', { create: true });
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { namespace: 'own-dirs-restart', persistence: 'preferred' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const from = sandbox.vfs.backend;
          await sandbox.fs.rm('/workspace', { recursive: true });
          await sandbox.fs.writeFile('/workspace', 'mine');
          await sandbox.fs.rename('/tmp', '/moved');
          if (to === 'opfs') await origin.removeEntry('own-dirs-restart');
          const restarted = await sandbox.restart({ preview: { src: '' } }).then(
            () => sandbox.vfs.backend,
            (error: Error) => error.message,
          );
          return {
            from,
            restarted,
            file: await sandbox.fs
              .readFile('/workspace', 'utf8')
              .catch((error: Error) => error.message),
            entries: (await sandbox.fs.readdir('/')).map((e: { name: string }) => e.name).sort(),
          };
        } finally {
          sandbox.dispose();
        }
      },
      { root, to },
    );
    expect(after).toEqual({
      from: 'memory',
      restarted: to,
      file: 'mine',
      entries: ['moved', 'tmp', 'workspace'],
    });
  });

test('a restart from memory to a disk with a file in the place of /workspace keeps both', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const after = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const boot = () =>
      createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { namespace: 'own-dirs-both', persistence: 'preferred' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
    const origin = await navigator.storage.getDirectory();
    await origin.getFileHandle('own-dirs-both', { create: true });
    const sandbox = await boot();
    try {
      const from = sandbox.vfs.backend;
      await sandbox.fs.writeFile('/app/x', 'new');
      await origin.removeEntry('own-dirs-both');
      const saved = await boot();
      await saved.fs.rm('/workspace', { recursive: true });
      await saved.fs.writeFile('/workspace', 'saved');
      saved.dispose();
      const restarted = await sandbox.restart({ preview: { src: '' } }).then(
        () => sandbox.vfs.backend,
        (error: Error) => error.message,
      );
      const read = (path: string) =>
        sandbox.fs.readFile(path, 'utf8').catch((error: Error) => error.message);
      return { from, restarted, saved: await read('/workspace'), written: await read('/app/x') };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(after).toEqual({ from: 'memory', restarted: 'opfs', saved: 'saved', written: 'new' });
});
