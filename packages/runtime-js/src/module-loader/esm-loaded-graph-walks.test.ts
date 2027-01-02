import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { realmRecord } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { RUNTIME_JS_ROOT_KEY } from '../internal/worker-globals.ts';
import { createModuleLoader } from './loader.ts';

function barrelFixture(leaves: number, users: number): Record<string, string> {
  const files: Record<string, string> = {};
  let index = '';
  for (let i = 0; i < leaves; i += 1) {
    files[`/leaf${i}.mjs`] = `export const v${i} = ${i};`;
    index += `export * from './leaf${i}.mjs';\n`;
  }
  files['/big.mjs'] = index;
  for (let i = 0; i < users; i += 1) {
    files[`/imp${i}.mjs`] = `import { v${i} } from './big.mjs'; export default v${i};`;
    files[`/req${i}.mjs`] = `import { v${i} } from './big.mjs'; export default v${i};`;
  }
  return files;
}

/** Count `registry.get` calls during `run` — deterministic, independent of machine speed. */
async function countRegistryGets(
  loader: ReturnType<typeof createModuleLoader>,
  run: () => Promise<void> | void,
): Promise<number> {
  const original = loader.registry.get.bind(loader.registry);
  let gets = 0;
  loader.registry.get = (id: string) => {
    gets += 1;
    return original(id);
  };
  try {
    await run();
    return gets;
  } finally {
    loader.registry.get = original;
  }
}

/** Run `node <entry>` over `files` in a fresh temp dir and return stdout. */
function runLiveNode(files: Record<string, string>, entry: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-esm-loaded-walks-')));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = join(root, rel.replace(/^\//, ''));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const result = spawnSync(process.execPath, [entry.replace(/^\//, '')], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('loaded ESM graph walk cutoffs', () => {
  it('small import() and require() into an already-loaded ESM graph are O(new modules)', async () => {
    const measure = async (leaves: number, initialMode: 'import' | 'require') => {
      const vfs = new MemoryFsSync();
      vfs.loadFixture(barrelFixture(leaves, 6));
      const loader = createModuleLoader(vfs, { cwd: '/' });
      if (initialMode === 'import') await loader.import('./big.mjs', '/entry.mjs');
      else loader.require('./big.mjs', '/entry.cjs');

      const importGets = await countRegistryGets(loader, async () => {
        for (let i = 0; i < 5; i += 1) {
          const ns = await loader.import(`./imp${i}.mjs`, '/entry.mjs');
          expect(ns.default).toBe(i);
        }
      });
      const requireGets = await countRegistryGets(loader, () => {
        for (let i = 0; i < 5; i += 1) {
          const ns = loader.require(`./req${i}.mjs`, '/entry.cjs') as { default: number };
          expect(ns.default).toBe(i);
        }
      });
      return { importGets, requireGets };
    };

    for (const mode of ['import', 'require'] as const) {
      const small = await measure(20, mode);
      const large = await measure(400, mode);
      // Must be identical regardless of whether the loaded subgraph has 20 or 400 leaves.
      expect(large).toEqual(small);
    }
  });

  it('loader.invalidate(id) on a transitive dependency preserves import() and require() semantics', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/child.mjs':
        'globalThis.__childRuns = (globalThis.__childRuns ?? 0) + 1; export const a = 1;',
      '/parent.mjs': "export * from './child.mjs';",
      '/via-import.mjs': "export { a } from './parent.mjs';",
      '/via-require-named.mjs': "import { a } from './parent.mjs'; export default a;",
      '/via-require-star.mjs': "export * from './parent.mjs';",
    });
    const guest = globalThis as Record<string, unknown>;
    guest.__childRuns = 0;
    try {
      // 1. After invalidate(child): require() does not re-prepare child.
      const loaderReq = createModuleLoader(vfs, { cwd: '/' });
      await loaderReq.import('./parent.mjs', '/entry.mjs');
      expect(guest.__childRuns).toBe(1);
      loaderReq.invalidate('/child.mjs');
      expect(() => loaderReq.require('./via-require-named.mjs', '/entry.cjs')).toThrow(SyntaxError);
      expect(
        Object.keys(loaderReq.require('./via-require-star.mjs', '/entry.cjs') as object),
      ).toEqual([]);
      // Subsequent import() after require() while missing still re-prepares child from held text
      // without running it and links cleanly (re-exporting 'a' without evaluating its TDZ slot).
      const ns = await loaderReq.import('./via-import.mjs', '/entry.mjs');
      expect(Object.keys(ns)).toEqual(['a']);
      expect(() => ns.a).toThrow(ReferenceError);
      expect(guest.__childRuns).toBe(1);
    } finally {
      Reflect.deleteProperty(guest, '__childRuns');
    }
  });

  it('concurrent invalidate during in-flight import turns does not mark a broken closure ready', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/child.mjs': 'export const a = 1;',
      '/parent.mjs': "export * from './child.mjs';",
      '/first.mjs': "import { a } from './parent.mjs'; export default a;",
      '/second.mjs': "export { a } from './parent.mjs';",
    });
    const loader = createModuleLoader(vfs, { cwd: '/' });
    await loader.import('./parent.mjs', '/entry.mjs');

    // Start import of a new module over the already-loaded parent (runs 4 microtask turns
    // before instantiation finishes and markClosureReady runs).
    const first = loader.import('./first.mjs', '/entry.mjs');
    await Promise.resolve();
    loader.invalidate('/child.mjs');
    expect((await first).default).toBe(1);
    expect(loader.registry.readyEsm.size).toBe(0);

    // /child.mjs was dropped mid-flight: a subsequent import must still walk /parent.mjs and
    // re-prepare /child.mjs from held text rather than stopping at a poisoned readyEsm entry.
    const second = await loader.import('./second.mjs', '/entry.mjs');
    expect(Object.keys(second)).toEqual(['a']);
  });

  it('require() enforces ERR_REQUIRE_ASYNC_MODULE across cyclic TLA graphs without false caching', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/a.mjs': "import { b } from './b.mjs'; export const a = () => b;",
      '/b.mjs':
        "import { a } from './a.mjs'; import { c } from './c.mjs'; export const b = c + typeof a;",
      '/c.mjs': 'export const c = await Promise.resolve(42);',
      '/from-a.mjs': "import { a } from './a.mjs'; export default a();",
      '/from-b.mjs': "import { b } from './b.mjs'; export default b;",
    });
    const loader = createModuleLoader(vfs, { cwd: '/' });
    await loader.import('./b.mjs', '/entry.mjs');

    // Requiring B visits A first in DFS (back-edge to B), then discovers C has TLA.
    // A must NOT be cached as sync=false!
    expect(() => loader.require('./b.mjs', '/entry.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );
    expect(() => loader.require('./a.mjs', '/entry.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );
    expect(() => loader.require('./from-a.mjs', '/entry.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );
    expect(() => loader.require('./from-b.mjs', '/entry.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );
  });

  it('invalidate replacing sync dep with TLA (even after require while missing) refuses require()', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/dep.mjs': 'export const x = 1;',
      '/parent.mjs': "export * from './dep.mjs'; export const y = 10;",
      '/via1.mjs': "import './parent.mjs'; export default 1;",
      '/via2.mjs': "import { y } from './parent.mjs'; export default y;",
      '/via3.mjs': "import { y } from './parent.mjs'; export default y;",
    });
    const loader = createModuleLoader(vfs, { cwd: '/' });
    await loader.import('./parent.mjs', '/main.mjs');

    // Drop dep, require a fresh importer while dep is missing (must not cache parent as sync=false),
    // then rewrite dep with TLA and import dep without another invalidate.
    loader.invalidate('/dep.mjs');
    expect((loader.require('./via1.mjs', '/main.cjs') as { default: number }).default).toBe(1);
    vfs.loadFixture({ '/dep.mjs': 'export const x = await Promise.resolve(2);' });
    await loader.import('./dep.mjs', '/main.mjs');

    expect(() => loader.require('./via2.mjs', '/main.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );
    expect(() => loader.require('./parent.mjs', '/main.cjs')).toThrow(
      expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }),
    );

    // And reversing it back to sync allows require() again.
    vfs.loadFixture({ '/dep.mjs': 'export const x = 3;' });
    loader.invalidate('/dep.mjs');
    await loader.import('./dep.mjs', '/main.mjs');
    expect((loader.require('./via3.mjs', '/main.cjs') as { default: number }).default).toBe(10);
  });

  it('does not publish dead esmStash on realmRecord.__rifty or globalThis', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/a.mjs': 'export const a = 1;',
      '/b.mjs': "import { a } from './a.mjs'; export const b = a + 1;",
    });
    const loader = createModuleLoader(vfs, { cwd: '/' });
    expect((await loader.import('./b.mjs', '/entry.mjs')).b).toBe(2);
    const root = realmRecord[RUNTIME_JS_ROOT_KEY] as Record<string, unknown> | undefined;
    expect(root && 'esmStash' in root).toBeFalsy();
    expect('__riftyEsmStash' in globalThis).toBe(false);
  });

  it('matches live Node on loaded-graph require(esm), TLA cycles, failed cycles, and prep errors', async () => {
    const files: Record<string, string> = {
      '/sync-leaf.mjs': 'export const v = 7;',
      '/sync-mid.mjs': "export * from './sync-leaf.mjs';",
      '/sync-new-imp.mjs': "import { v } from './sync-mid.mjs'; export default v + 1;",
      '/sync-new-req.mjs': "import { v } from './sync-mid.mjs'; export default v + 2;",
      '/tla-c.mjs': 'export const c = await Promise.resolve(10);',
      '/tla-a.mjs': "import { b } from './tla-b.mjs'; export const a = () => b;",
      '/tla-b.mjs':
        "import { a } from './tla-a.mjs'; import { c } from './tla-c.mjs'; export const b = c;",
      '/tla-use.mjs': "import { a } from './tla-a.mjs'; export default a();",
      '/fail-a.mjs': "import './fail-b.mjs'; throw new Error('cycle-boom');",
      '/fail-b.mjs': "import './fail-a.mjs'; export const ok = 1;",
      '/fail-use.mjs': "import { ok } from './fail-b.mjs'; export default ok;",
      '/prep-bad.mjs':
        "import './sync-mid.mjs'; import { missing } from './sync-leaf.mjs'; export default missing;",
      '/driver.cjs': `
(async () => {
  const out = [];
  const capture = async (label, fn) => {
    try { out.push([label, 'ok', await fn()]); }
    catch (e) { out.push([label, 'err', e.code ?? e.name, e.code ? null : e.message.split(' (')[0]]); }
  };

  await import('./sync-mid.mjs');
  await capture('sync-imp', async () => (await import('./sync-new-imp.mjs')).default);
  await capture('sync-req', () => require('./sync-new-req.mjs').default);
  await capture('sync-req-loaded', () => require('./sync-mid.mjs').v);

  await import('./tla-b.mjs');
  await capture('tla-req-b', () => require('./tla-b.mjs'));
  await capture('tla-req-a', () => require('./tla-a.mjs'));
  await capture('tla-req-new', () => require('./tla-use.mjs'));

  await capture('fail-cycle-a', () => import('./fail-a.mjs'));
  await capture('fail-cycle-b-imp', () => import('./fail-b.mjs'));
  await capture('fail-cycle-use-imp', () => import('./fail-use.mjs'));
  await capture('fail-cycle-b-req', () => require('./fail-b.mjs'));

  await capture('prep-bad-imp', () => import('./prep-bad.mjs'));
  await capture('prep-bad-req', () => require('./prep-bad.mjs'));

  console.log(JSON.stringify(out));
})();
`,
    };

    const nodeOut = JSON.parse(runLiveNode(files, '/driver.cjs')) as unknown[];

    const vfs = new MemoryFsSync();
    vfs.loadFixture(files);
    const loader = createModuleLoader(vfs, { cwd: '/' });
    const riftyOut: unknown[] = [];
    const capture = async (label: string, fn: () => unknown) => {
      try {
        riftyOut.push([label, 'ok', await fn()]);
      } catch (error) {
        const e = error as { code?: string; name?: string; message?: string };
        riftyOut.push([
          label,
          'err',
          e.code ?? e.name,
          e.code ? null : (e.message ?? '').split(' (')[0],
        ]);
      }
    };

    await loader.import('./sync-mid.mjs', '/driver.cjs');
    await capture(
      'sync-imp',
      async () => (await loader.import('./sync-new-imp.mjs', '/driver.cjs')).default,
    );
    await capture(
      'sync-req',
      () => (loader.require('./sync-new-req.mjs', '/driver.cjs') as { default: number }).default,
    );
    await capture(
      'sync-req-loaded',
      () => (loader.require('./sync-mid.mjs', '/driver.cjs') as { v: number }).v,
    );

    await loader.import('./tla-b.mjs', '/driver.cjs');
    await capture('tla-req-b', () => loader.require('./tla-b.mjs', '/driver.cjs'));
    await capture('tla-req-a', () => loader.require('./tla-a.mjs', '/driver.cjs'));
    await capture('tla-req-new', () => loader.require('./tla-use.mjs', '/driver.cjs'));

    await capture('fail-cycle-a', () => loader.import('./fail-a.mjs', '/driver.cjs'));
    await capture('fail-cycle-b-imp', () => loader.import('./fail-b.mjs', '/driver.cjs'));
    await capture('fail-cycle-use-imp', () => loader.import('./fail-use.mjs', '/driver.cjs'));
    await capture('fail-cycle-b-req', () => loader.require('./fail-b.mjs', '/driver.cjs'));

    await capture('prep-bad-imp', () => loader.import('./prep-bad.mjs', '/driver.cjs'));
    await capture('prep-bad-req', () => loader.require('./prep-bad.mjs', '/driver.cjs'));

    // Normalize path in SyntaxError messages (Node uses file:// URL, rifty uses vfs path).
    const normalize = (rows: unknown[]) =>
      rows.map((row) => {
        const [label, status, codeOrName, msg] = row as [string, string, unknown, string | null];
        if (typeof msg === 'string' && msg.includes('does not provide an export named')) {
          return [label, status, codeOrName, msg.replace(/'[^']+'/, "'<file>'")];
        }
        return row;
      });

    expect(normalize(riftyOut)).toEqual(normalize(nodeOut));
  });
});
