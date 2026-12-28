import { readFileSync } from 'node:fs';
import type {
  SandboxCommandRun,
  SandboxOpening,
  ToolchainSandbox,
} from '../../packages/rifty/src/index.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// packages/rifty/README.md §One namespace across tabs: its host code, run as is (#634).
const root = process.cwd().replaceAll('\\', '/');
const readme = readFileSync('packages/rifty/README.md', 'utf8');
const recipe = /<!-- namespace-holder recipe -->\n```js\n([\s\S]*?)```/.exec(readme)?.[1];

/** The README's `namespaceHolder` return value, typed for this spec. */
interface Holder {
  take(): Promise<{
    readonly answer: string;
    readonly opening?: SandboxOpening<ToolchainSandbox>;
  }>;
  release(): Promise<string>;
  readonly sandbox: ToolchainSandbox | null;
}

/** Page globals one tab keeps. */
interface Tab {
  holder: Holder;
  released: number;
  phases: string[];
  /** The host's own turn, read by the holder's `isBusy`. */
  busy: boolean;
  active?: SandboxCommandRun;
  namespaceHolder: (options: object) => Holder;
}

async function holderPage(page: Page, namespace: string, answerMs?: number): Promise<Page> {
  if (recipe === undefined || !recipe.includes("from '@riftydev/sdk'"))
    throw new Error('README namespace-holder recipe not found');
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ recipe, root, namespace, answerMs }) => {
      const sdkUrl = `${location.origin}/@fs${root}/packages/rifty/src/index.ts`;
      const code = recipe.replace("'@riftydev/sdk'", JSON.stringify(sdkUrl));
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const { namespaceHolder } = await import(url);
      const g = globalThis as unknown as Tab;
      g.released = 0;
      g.phases = [];
      g.busy = false;
      g.namespaceHolder = namespaceHolder;
      g.holder = namespaceHolder(
        {
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { namespace, persistence: 'required' },
          startupTimeoutMs: 10_000,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        },
        {
          isBusy: () => g.busy,
          onReleased: () => {
            g.released += 1;
          },
          ...(answerMs === undefined ? {} : { answerMs }),
        },
      );
    },
    { recipe, root, namespace, answerMs },
  );
  return page;
}

interface Taken {
  readonly answer: string;
  readonly backend?: string;
  readonly files?: readonly string[];
}

/** holder.take(); on an opening, await it and read what the owner left. */
const take = (page: Page, read: readonly string[] = []) =>
  page.evaluate(async (read): Promise<Taken> => {
    const g = globalThis as unknown as Tab;
    const { answer, opening } = await g.holder.take();
    if (opening === undefined) return { answer };
    opening.runtime.on((event) => {
      if (event.type === 'progress' && event.operation === 'boot') g.phases.push(event.phase);
    });
    const sandbox = await opening;
    const files = await Promise.all(read.map((path) => sandbox.fs.readFile(path, 'utf8')));
    return { answer, backend: sandbox.vfs.backend, files };
  }, read);

const state = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as unknown as Tab;
    return { owns: g.holder.sandbox !== null, released: g.released };
  });

test('busy while the host keeps its command, released when idle, taker reads the owner files', async ({
  page,
  context,
}) => {
  const namespace = `handover-${crypto.randomUUID()}`;
  const owner = await holderPage(page, namespace);
  const taker = await holderPage(await context.newPage(), namespace);
  try {
    expect(await take(owner)).toEqual({ answer: 'no-answer', backend: 'opfs', files: [] });
    await owner.evaluate(async () => {
      const g = globalThis as unknown as Tab;
      const owned = g.holder.sandbox;
      if (owned === null) throw new Error('owner does not hold the namespace');
      const project = owned.project({ root: '/app' });
      await project.fs.writeFile('package.json', '{"name":"app","version":"1.0.0"}');
      await project.fs.writeFile('src/turn.txt', 'written by the owner');
      let entered!: () => void;
      const entrance = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const active = project.run('echo ENTERED && sleep 30');
      g.active = active;
      g.busy = true;
      active.onOutput(({ chunk }: { chunk: string }) => {
        if (chunk.includes('ENTERED')) entered();
      });
      await entrance;
    });

    expect(await take(taker)).toEqual({ answer: 'busy' });
    expect(await state(owner)).toEqual({ owns: true, released: 0 });
    expect(await state(taker)).toEqual({ owns: false, released: 0 });
    // The owner's own release() and take() get the same answer.
    expect(
      await owner.evaluate(async () => {
        const { holder } = globalThis as unknown as Tab;
        const [refusals, taken] = await Promise.all([
          Promise.all([holder.release(), holder.release(), holder.release()]),
          holder.take(),
        ]);
        const late = await Promise.all([holder.release(), holder.release(), holder.release()]);
        return {
          refusals: [...refusals, ...late],
          taken: taken.answer,
          opening: taken.opening !== undefined,
          owns: holder.sandbox !== null,
        };
      }),
    ).toEqual({
      refusals: ['busy', 'busy', 'busy', 'busy', 'busy', 'busy'],
      taken: 'owned',
      opening: false,
      owns: true,
    });
    const stillRuns = await owner.evaluate(async () => {
      const { active, holder } = globalThis as unknown as Tab;
      if (active === undefined || holder.sandbox === null) throw new Error('owner lost its turn');
      const { status } = await active.stop();
      (globalThis as unknown as Tab).busy = false;
      return { read: await holder.sandbox.fs.readFile('/app/src/turn.txt', 'utf8'), status };
    });
    expect(stillRuns.read).toBe('written by the owner');
    expect(stillRuns.status).not.toBe('exited');

    expect(await take(taker, ['/app/src/turn.txt', '/app/package.json'])).toEqual({
      answer: 'released',
      backend: 'opfs',
      files: ['written by the owner', '{"name":"app","version":"1.0.0"}'],
    });
    expect(await state(owner)).toEqual({ owns: false, released: 1 });
    expect(await state(taker)).toEqual({ owns: true, released: 0 });
    // Attached after take() resolves: worker-spawned is past; waiting depends on native release timing.
    expect(await taker.evaluate(() => (globalThis as unknown as Tab).phases)).toEqual(
      expect.arrayContaining(['storage-admitted', 'toolchain-ready']),
    );

    // And back: the first owner takes it from the idle taker.
    await taker.evaluate(() =>
      (globalThis as unknown as Tab).holder.sandbox?.fs.writeFile(
        '/app/src/turn.txt',
        'written by the taker',
      ),
    );
    expect(await take(owner, ['/app/src/turn.txt'])).toEqual({
      answer: 'released',
      backend: 'opfs',
      files: ['written by the taker'],
    });
    expect(await state(taker)).toEqual({ owns: false, released: 1 });
  } finally {
    for (const p of [owner, taker])
      await p.evaluate(() => (globalThis as unknown as Tab).holder.release());
    await taker.close();
  }
});

test('one tab takes and releases in call order; a release() queued during its opening releases it', async ({
  page,
  context,
}) => {
  const namespace = `handover-abandon-${crypto.randomUUID()}`;
  const owner = await holderPage(page, namespace);
  const abandoner = await holderPage(await context.newPage(), namespace);
  // answerMs 1: the third tab opens at once, while the abandoner may still hold the guard.
  const third = await holderPage(await context.newPage(), namespace, 1);
  try {
    await take(owner);
    await owner.evaluate(() =>
      (globalThis as unknown as Tab).holder.sandbox?.fs.writeFile('/app/kept.txt', 'kept'),
    );
    const abandoned = abandoner.evaluate(async () => {
      const g = globalThis as unknown as Tab;
      const firstTake = g.holder.take();
      const secondTake = g.holder.take();
      const first = await firstTake;
      const { opening } = first;
      if (opening === undefined) return { answer: first.answer };
      let admitted!: () => void;
      const admission = new Promise<void>((resolve) => {
        admitted = resolve;
      });
      opening.runtime.on((event) => {
        if (event.type === 'progress' && event.phase === 'storage-admitted') admitted();
      });
      await Promise.race([admission, opening]);
      // The host stopped wanting it: release() runs after the take, so it releases what it
      // opened; a second release() settles after the first did.
      const order: unknown[] = [];
      const releases = [
        g.holder.release().then((answer) => order.push(['first', answer])),
        g.holder.release().then((answer) => order.push(['second', answer, g.released])),
      ];
      (globalThis as unknown as { releasing: Promise<unknown> }).releasing = Promise.all(
        releases,
      ).then(() => order);
      // Queued behind the first take, the second finds the tab owning.
      const second = await secondTake;
      return { answer: first.answer, second: second.answer, opening: second.opening };
    });
    expect(await abandoned).toEqual({ answer: 'released', second: 'owned' });

    const taken = await take(third, ['/app/kept.txt']);
    expect(taken).toEqual({ answer: 'no-answer', backend: 'opfs', files: ['kept'] });
    // Whether its first guard attempt meets the abandoner's sandbox is timing: either way it is admitted.
    expect(await third.evaluate(() => (globalThis as unknown as Tab).phases)).toEqual(
      expect.arrayContaining(['storage-admitted', 'toolchain-ready']),
    );
    expect(
      await abandoner.evaluate(async () => {
        const g = globalThis as unknown as Tab;
        const { releasing } = globalThis as unknown as { releasing: Promise<unknown> };
        return { released: await releasing, owns: g.holder.sandbox !== null, count: g.released };
      }),
    ).toEqual({
      released: [
        ['first', 'released'],
        ['second', 'free', 1],
      ],
      owns: false,
      count: 1,
    });
  } finally {
    for (const p of [owner, abandoner, third])
      await p.evaluate(() => (globalThis as unknown as Tab).holder.release());
    await abandoner.close();
    await third.close();
  }
});

test('isBusy keeps an owner with a resident; a sandbox disposed outside the holder is released', async ({
  page,
  context,
}) => {
  const namespace = `handover-busy-${crypto.randomUUID()}`;
  const owner = await holderPage(page, namespace);
  const taker = await holderPage(await context.newPage(), namespace);
  try {
    // Memory has no guard and no files to hand over: the holder refuses it.
    expect(
      await owner.evaluate(() => {
        try {
          (globalThis as unknown as Tab).namespaceHolder({ storage: { namespace: 'x' } });
          return 'accepted';
        } catch (error) {
          return (error as Error).message;
        }
      }),
    ).toMatch(/persistence 'required'/);

    await take(owner);
    const preview = await owner.evaluate(async () => {
      const g = globalThis as unknown as Tab;
      const owned = g.holder.sandbox;
      if (owned === null) throw new Error('owner does not hold the namespace');
      await owned.fs.writeFile('/r/kept.txt', 'kept');
      await owned.fs.writeFile(
        '/r/node_modules/.bin/plain-dev',
        "#!/usr/bin/env node\nimport('../plain-dev/server.cjs');\n",
      );
      await owned.fs.writeFile(
        '/r/node_modules/plain-dev/package.json',
        JSON.stringify({ name: 'plain-dev', type: 'commonjs' }),
      );
      await owned.fs.writeFile(
        '/r/node_modules/plain-dev/server.cjs',
        "require('node:http').createServer((_q, res) => res.end('up')).listen(5194, '127.0.0.1');",
      );
      const resident = await owned.toolchain.startBin({
        cwd: '/r',
        binPath: '/r/node_modules/.bin/plain-dev',
        args: [],
        port: 5194,
      });
      g.busy = true;
      return resident.previewUrl;
    });
    expect(preview).toContain('5194');

    // flush() does not refuse a resident: only the host's isBusy keeps it.
    expect(await take(taker)).toEqual({ answer: 'busy' });
    expect(await state(owner)).toEqual({ owns: true, released: 0 });
    await owner.evaluate(() => {
      (globalThis as unknown as Tab).busy = false;
    });
    expect(await take(taker, ['/r/kept.txt'])).toEqual({
      answer: 'released',
      backend: 'opfs',
      files: ['kept'],
    });
    expect(await state(owner)).toEqual({ owns: false, released: 1 });

    // Synchronous guest code holds the flush: release waits for it (3 s loop, answerMs 1 s,
    // startupTimeoutMs 10 s): the owner answers late, the asker has opened on no-answer.
    await taker.evaluate(() => {
      const g = globalThis as unknown as Tab & { looped?: Promise<unknown> };
      g.looped = g.holder.sandbox?.runtime
        .eval('const t = Date.now(); while (Date.now() - t < 3000) {}')
        .then(({ ok }) => ok);
    });
    expect(await take(owner, ['/r/kept.txt'])).toEqual({
      answer: 'no-answer',
      backend: 'opfs',
      files: ['kept'],
    });
    expect(
      await taker.evaluate(async () => {
        const g = globalThis as unknown as Tab & { looped?: Promise<unknown> };
        return { looped: await g.looped, owns: g.holder.sandbox !== null, released: g.released };
      }),
    ).toEqual({ looped: true, owns: false, released: 1 });

    // Disposed past the holder (or a crashed Worker): flush fails without a kind, the holder releases.
    await owner.evaluate(() => (globalThis as unknown as Tab).holder.sandbox?.dispose());
    expect(await take(taker, ['/r/kept.txt'])).toEqual({
      answer: 'released',
      backend: 'opfs',
      files: ['kept'],
    });
    expect(await state(owner)).toEqual({ owns: false, released: 2 });
  } finally {
    for (const p of [owner, taker])
      await p.evaluate(() => (globalThis as unknown as Tab).holder.release());
    await taker.close();
  }
});
