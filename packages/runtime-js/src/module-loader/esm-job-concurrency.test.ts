import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createModuleLoader } from './loader.ts';

function loaderWith(files: Record<string, string>) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ ...files, '/work/package.json': '{"type":"module"}' });
  return createModuleLoader(vfs, { cwd: '/work' });
}

/** One host task: every promise job of a graph already started has run (the FS is synchronous). */
const hostTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('ESM job concurrency', () => {
  it('merges concurrently imported roots in the same ESM cycle', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/a.mjs': `
        globalThis.__concurrentCycleA = (globalThis.__concurrentCycleA || 0) + 1;
        import { b } from './b.mjs';
        export const a = 'A';
        export const seenB = () => b;
      `,
      '/work/b.mjs': `
        globalThis.__concurrentCycleB = (globalThis.__concurrentCycleB || 0) + 1;
        import { a } from './a.mjs';
        export const b = 'B';
        export const seenA = () => a;
      `,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });

    const [a, b] = await Promise.all([
      loader.import('./a.mjs', '/work/entry.cjs'),
      loader.import('./b.mjs', '/work/entry.cjs'),
    ]);

    expect([a.a, (a.seenB as () => unknown)()]).toEqual(['A', 'B']);
    expect([b.b, (b.seenA as () => unknown)()]).toEqual(['B', 'A']);
    expect(Reflect.get(globalThis, '__concurrentCycleA')).toBe(1);
    expect(Reflect.get(globalThis, '__concurrentCycleB')).toBe(1);
  });

  it('evaluates a top-level-await dependency of two overlapping graphs once', async () => {
    const runs: string[] = [];
    Reflect.set(globalThis, '__overlapRuns', runs);
    try {
      const loader = loaderWith({
        '/work/ra.mjs': "import { s } from './s.mjs'; export const v = 'ra' + s;",
        '/work/rb.mjs': "import { s } from './s.mjs'; export const v = 'rb' + s;",
        '/work/s.mjs': `
            globalThis.__overlapRuns.push('s');
            await new Promise((resolve) => setTimeout(resolve, 5));
            export const s = 'S';
          `,
      });
      const [ra, rb] = await Promise.all([
        loader.import('./ra.mjs', '/work/entry.mjs'),
        loader.import('./rb.mjs', '/work/entry.mjs'),
      ]);
      expect([ra.v, rb.v, runs]).toEqual(['raS', 'rbS', ['s']]);
    } finally {
      Reflect.deleteProperty(globalThis, '__overlapRuns');
    }
  });

  // Node v24.16.0 (oracle `s0,s1,a,b`): parents of an awaiting module run in the order they
  // reached it ([[AsyncEvaluationOrder]]), whichever graph started the module.
  it('resumes importers of a shared awaiting module in the order they reached it', async () => {
    const trace: string[] = [];
    let started = (): void => {};
    const sStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release = (): void => {};
    const sReleased = new Promise<void>((resolve) => {
      release = resolve;
    });
    Reflect.set(globalThis, '__orderTrace', trace);
    Reflect.set(globalThis, '__orderStarted', started);
    Reflect.set(globalThis, '__orderRelease', sReleased);
    try {
      const loader = loaderWith({
        '/work/a.mjs': "import './s.mjs'; globalThis.__orderTrace.push('a');",
        '/work/b.mjs': "import './s.mjs'; globalThis.__orderTrace.push('b');",
        '/work/s.mjs': `
            globalThis.__orderTrace.push('s0');
            globalThis.__orderStarted();
            await globalThis.__orderRelease;
            globalThis.__orderTrace.push('s1');
          `,
      });
      const a = loader.import('./a.mjs', '/work/entry.mjs');
      await sStarted;
      // b's graph reaches s only after a's graph has started it, and waits on it.
      const b = loader.import('./b.mjs', '/work/entry.mjs');
      await hostTask();
      release();
      await Promise.all([a, b]);
      expect(trace).toEqual(['s0', 's1', 'a', 'b']);
    } finally {
      Reflect.deleteProperty(globalThis, '__orderTrace');
      Reflect.deleteProperty(globalThis, '__orderStarted');
      Reflect.deleteProperty(globalThis, '__orderRelease');
    }
  });

  // Node: `import('./b')` waits only for b's own dependencies, never for an ancestor's
  // top-level await (parity `modules/esm-tla-dynamic-import-cycle`).
  it('settles a cycle closed through import() while an ancestor awaits it', async () => {
    const loader = loaderWith({
      '/work/entry.mjs': "import { loadB } from './a.mjs'; export const got = await loadB();",
      '/work/a.mjs': `
        export const fromA = 'A';
        export async function loadB() { return (await import('./b.mjs')).fromB; }
      `,
      '/work/b.mjs': "import { fromA } from './a.mjs'; export const fromB = 'B+' + fromA;",
    });
    const ns = await loader.import('./entry.mjs', '/work/main.mjs');
    expect(ns.got).toBe('B+A');
  });

  // Node v24.16.0 never settles this graph either: b statically needs the awaiting entry.
  it('keeps a cycle through the awaiting module itself pending, as Node', async () => {
    const loader = loaderWith({
      '/work/entry.mjs': "import { loadB } from './a.mjs'; export const got = await loadB();",
      '/work/a.mjs': "export async function loadB() { return (await import('./b.mjs')).fromB; }",
      '/work/b.mjs': "import { got } from './entry.mjs'; export const fromB = 'B';",
    });
    let settled = 'pending';
    loader.import('./entry.mjs', '/work/main.mjs').then(
      () => {
        settled = 'fulfilled';
      },
      () => {
        settled = 'rejected';
      },
    );
    await hostTask();
    expect(settled).toBe('pending');
  });

  // A module whose own preparation fails is dead for every graph observing it: their imports
  // reject with its error (they waited forever), and a later import prepares it again
  // (ADR-0348 D1), also where the graph that started it was already rolled back.
  it('retries a module that failed under a rolled-back graph', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': '{"type":"module"}',
      '/work/ra.mjs': "import './bad.mjs'; import './s.mjs';",
      '/work/bad.mjs': 'export const = 1;',
      '/work/rb.mjs': "import { s } from './s.mjs'; export const rb = 'rb' + s;",
      '/work/s.mjs': "import { x } from './x.mjs'; export const s = 's' + x;",
      '/work/x.mjs': 'export const = 2;',
    });
    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error: Error) => error.message,
      );
    const first = await Promise.all([
      outcome(loader.import('./ra.mjs', '/work/e.mjs')),
      outcome(loader.import('./rb.mjs', '/work/e.mjs')),
    ]);
    expect(first).toEqual(["Unexpected token '='", "Unexpected token '='"]);
    vfs.writeFileSync('/work/x.mjs', new TextEncoder().encode("export const x = 'x';"));
    expect((await loader.import('./rb.mjs', '/work/e.mjs')).rb).toBe('rbsx');
    expect((await loader.import('./x.mjs', '/work/e.mjs')).x).toBe('x');
  });

  it('fails a graph observing a root whose own preparation fails', async () => {
    const loader = loaderWith({
      '/work/r.mjs': 'export const = 1;',
      '/work/q.mjs': "import './r.mjs';",
    });
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (error: Error) => error.message,
      );
    const r = outcome(loader.import('./r.mjs', '/work/e.mjs'));
    const q = outcome(loader.import('./q.mjs', '/work/e.mjs'));
    expect([await r, await q]).toEqual(["Unexpected token '='", "Unexpected token '='"]);
  });
});
