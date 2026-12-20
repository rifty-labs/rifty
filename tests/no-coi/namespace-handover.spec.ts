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
  active?: SandboxCommandRun;
  abandoned?: Promise<unknown>;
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
      g.holder = namespaceHolder(
        {
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        },
        {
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

test('busy while a command runs, released when idle, taker reads the owner files', async ({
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
      active.onOutput(({ chunk }: { chunk: string }) => {
        if (chunk.includes('ENTERED')) entered();
      });
      await entrance;
    });

    expect(await take(taker)).toEqual({ answer: 'busy' });
    expect(await state(owner)).toEqual({ owns: true, released: 0 });
    expect(await state(taker)).toEqual({ owns: false, released: 0 });
    const stillRuns = await owner.evaluate(async () => {
      const { active, holder } = globalThis as unknown as Tab;
      if (active === undefined || holder.sandbox === null) throw new Error('owner lost its turn');
      const { status } = await active.stop();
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

test('an abandoned opening released on resolution frees the namespace for a waiting tab', async ({
  page,
  context,
}) => {
  const namespace = `handover-abandon-${crypto.randomUUID()}`;
  const owner = await holderPage(page, namespace);
  const abandoner = await holderPage(await context.newPage(), namespace);
  // answerMs 1: the third tab opens at once, while the abandoned opening holds the guard.
  const third = await holderPage(await context.newPage(), namespace, 1);
  try {
    await take(owner);
    await owner.evaluate(() =>
      (globalThis as unknown as Tab).holder.sandbox?.fs.writeFile('/app/kept.txt', 'kept'),
    );
    expect(
      await abandoner.evaluate(async () => {
        const g = globalThis as unknown as Tab;
        const { answer, opening } = await g.holder.take();
        if (opening === undefined) return answer;
        let admitted!: () => void;
        const admission = new Promise<void>((resolve) => {
          admitted = resolve;
        });
        opening.runtime.on((event) => {
          if (event.type === 'progress' && event.phase === 'storage-admitted') admitted();
        });
        // The host stopped wanting it: README's release on resolution.
        g.abandoned = opening.then(
          () => g.holder.release(),
          () => {},
        );
        await Promise.race([admission, opening]);
        return answer;
      }),
    ).toBe('released');

    const taken = await take(third, ['/app/kept.txt']);
    expect(taken).toEqual({ answer: 'no-answer', backend: 'opfs', files: ['kept'] });
    // Whether its first guard attempt meets the abandoned opening is timing: either way it is admitted.
    expect(await third.evaluate(() => (globalThis as unknown as Tab).phases)).toEqual(
      expect.arrayContaining(['storage-admitted', 'toolchain-ready']),
    );
    expect(
      await abandoner.evaluate(async () => {
        const g = globalThis as unknown as Tab;
        return { released: await g.abandoned, owns: g.holder.sandbox !== null };
      }),
    ).toEqual({ released: 'released', owns: false });
  } finally {
    for (const p of [owner, abandoner, third])
      await p.evaluate(() => (globalThis as unknown as Tab).holder.release());
    await abandoner.close();
    await third.close();
  }
});
