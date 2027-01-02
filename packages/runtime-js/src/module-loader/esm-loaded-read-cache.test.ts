import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import '../builtins/index.ts';
import { createModuleLoader } from './loader.ts';
import { createTwinSubstitutionHook } from './twin-substitution.ts';

function countingFs(): { fs: MemoryFsSync; reads: Map<string, number> } {
  const fs = new MemoryFsSync();
  const reads = new Map<string, number>();
  const orig = fs.readFileBytesSync.bind(fs);
  fs.readFileBytesSync = (path: string): Uint8Array => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return orig(path);
  };
  return { fs, reads };
}

function runInNode(
  files: Record<string, string>,
  entry: string,
  setup?: (dir: string) => void,
): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-esm-loaded-read-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    setup?.(dir);
    const res = spawnSync(process.execPath, [entry], { cwd: dir, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    return res.stdout.trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('ESM loaded-module read skipping', () => {
  it('reads an already-loaded ESM module from VFS only once across static, cyclic, and dynamic importers', async () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ type: 'module' }),
      '/app/shared.mjs': 'export const token = { id: 1 };\n',
      '/app/sub/typed.js': "import { token } from '../shared.mjs';\nexport const ref = token;\n",
      '/app/cyc-a.mjs': "import { b } from './cyc-b.mjs';\nexport const a = () => b;\n",
      '/app/cyc-b.mjs':
        "import { a } from './cyc-a.mjs';\nexport const b = 7;\nexport const getA = () => a;\n",
      '/app/i1.mjs':
        "import { token } from './shared.mjs';\nimport { ref } from './sub/typed.js';\nexport const ok = token === ref;\n",
      '/app/i2.mjs':
        "import { token } from './shared.mjs';\nimport { ref } from './sub/typed.js';\nexport const check = async () => (await import('./shared.mjs')).token === token && token === ref;\n",
      '/app/sub/i3.mjs':
        "import { token } from '../shared.mjs';\nimport { ref } from './typed.js';\nexport const ok = token === ref;\n",
      '/app/entry.mjs': [
        "import { token } from './shared.mjs';",
        "import { ok as o1 } from './i1.mjs';",
        "import { check } from './i2.mjs';",
        "import { ok as o3 } from './sub/i3.mjs';",
        "import { a } from './cyc-a.mjs';",
        'const dyn = await import("./shared.mjs");',
        'export const summary = { o1, o2: await check(), o3, same: dyn.token === token, cyc: a() };',
      ].join('\n'),
    });

    const loader = createModuleLoader(fs, { cwd: '/app' });
    const entry = (await loader.import('./entry.mjs', '/app/__entry.mjs')) as {
      summary: Record<string, unknown>;
    };
    expect(entry.summary).toEqual({ o1: true, o2: true, o3: true, same: true, cyc: 7 });

    // Re-importing through the loader directly also skips VFS reads.
    const again = (await loader.import('./shared.mjs', '/app/other.mjs')) as { token: unknown };
    expect(again.token).toEqual({ id: 1 });

    expect(reads.get('/app/shared.mjs')).toBe(1);
    expect(reads.get('/app/sub/typed.js')).toBe(1);
    expect(reads.get('/app/cyc-a.mjs')).toBe(1);
    expect(reads.get('/app/cyc-b.mjs')).toBe(1);
  });

  it('re-reads fresh bytes after loader.invalidate(id) including same-length 1-byte flips', async () => {
    const { fs, reads } = countingFs();
    const v1 = "export const tag = 'v1';\n";
    const v2 = "export const tag = 'v2';\n";
    const v3 = "export const tag = 'v3';\n";
    expect(Buffer.byteLength(v1)).toBe(Buffer.byteLength(v2));
    expect(Buffer.byteLength(v2)).toBe(Buffer.byteLength(v3));

    fs.loadFixture({ '/app/mod.mjs': v1 });
    const loader = createModuleLoader(fs, { cwd: '/app' });

    expect((await loader.import('./mod.mjs', '/app/entry.mjs')).tag).toBe('v1');
    expect((await loader.import('./mod.mjs', '/app/entry.mjs')).tag).toBe('v1');
    expect(reads.get('/app/mod.mjs')).toBe(1);

    // Same-length 1-byte flip without invalidate stays cached (no re-read).
    fs.loadFixture({ '/app/mod.mjs': v2 });
    expect((await loader.import('./mod.mjs', '/app/entry.mjs')).tag).toBe('v1');
    expect(reads.get('/app/mod.mjs')).toBe(1);

    // Targeted invalidate drops both registry job and esmCanonicalPathCache.
    loader.invalidate('/app/mod.mjs');
    expect((await loader.import('./mod.mjs', '/app/entry.mjs')).tag).toBe('v2');
    expect(reads.get('/app/mod.mjs')).toBe(2);

    // Query-suffixed instance is also invalidated and re-reads fresh bytes on full invalidate.
    expect((await loader.import('./mod.mjs?q=1', '/app/entry.mjs')).tag).toBe('v2');
    expect(reads.get('/app/mod.mjs')).toBe(3);
    expect((await loader.import('./mod.mjs?q=1', '/app/entry.mjs')).tag).toBe('v2');
    expect(reads.get('/app/mod.mjs')).toBe(3);

    fs.loadFixture({ '/app/mod.mjs': v3 });
    loader.invalidate();
    expect((await loader.import('./mod.mjs?q=1', '/app/entry.mjs')).tag).toBe('v3');
    expect(reads.get('/app/mod.mjs')).toBe(4);
  });

  it.each(['import', 'require'] as const)(
    'keeps retargeted .mjs symlinks independent between import and require (parity with Node, %s first)',
    async (first) => {
      const files = {
        'a.mjs': "export const v = 'A';\n",
        'b.mjs': "export const v = 'B';\n",
        'driver.cjs': `
          const fs = require('node:fs');
          const path = require('node:path');
          const { pathToFileURL } = require('node:url');
          (async () => {
            const link = path.join(__dirname, 'link.mjs');
            const load = async (kind) =>
              kind === 'import' ? (await import(pathToFileURL(link).href)).v : require(link).v;
            const firstVal = await load(${JSON.stringify(first)});
            fs.unlinkSync(link);
            fs.symlinkSync(path.join(__dirname, 'b.mjs'), link);
            const secondVal = await load(${JSON.stringify(first === 'import' ? 'require' : 'import')});
            console.log(JSON.stringify([firstVal, secondVal]));
          })();
        `,
      };
      const nodeOut = runInNode(files, 'driver.cjs', (dir) => {
        symlinkSync(join(dir, 'a.mjs'), join(dir, 'link.mjs'));
      });
      expect(JSON.parse(nodeOut)).toEqual(['A', 'B']);

      const fs = new MemoryFsSync();
      fs.loadFixture({
        '/app/a.mjs': files['a.mjs'],
        '/app/b.mjs': files['b.mjs'],
      });
      fs.symlinkSync('/app/a.mjs', '/app/link.mjs');
      const loader = createModuleLoader(fs, { cwd: '/app' });
      const load = async (kind: 'import' | 'require') =>
        kind === 'import'
          ? (await loader.import('./link.mjs', '/app/entry.mjs')).v
          : (loader.require('./link.mjs', '/app/entry.cjs') as { v: string }).v;

      const firstVal = await load(first);
      fs.rmSync('/app/link.mjs', { recursive: false });
      fs.symlinkSync('/app/b.mjs', '/app/link.mjs');
      const secondVal = await load(first === 'import' ? 'require' : 'import');
      expect([firstVal, secondVal]).toEqual(JSON.parse(nodeOut));
    },
  );

  it('matches Node for ?query and #hash ESM specifiers while skipping repeat reads of cached URLs', async () => {
    const v1 =
      'globalThis.__qCount = (globalThis.__qCount || 0) + 1; export const n = globalThis.__qCount; export const ver = 1;\n';
    const v2 =
      'globalThis.__qCount = (globalThis.__qCount || 0) + 1; export const n = globalThis.__qCount; export const ver = 2;\n';
    const nodeOut = runInNode(
      {
        'q.mjs': v1,
        'run.mjs': `
          import fs from 'node:fs';
          import path from 'node:path';
          import { fileURLToPath, pathToFileURL } from 'node:url';
          const dir = path.dirname(fileURLToPath(import.meta.url));
          const u = pathToFileURL(path.join(dir, 'q.mjs')).href;
          const m0 = await import(u);
          const m1a = await import(u + '?v=1');
          const m1b = await import(u + '?v=1');
          const mh = await import(u + '#h1');
          fs.writeFileSync(path.join(dir, 'q.mjs'), ${JSON.stringify(v2)});
          const m1c = await import(u + '?v=1');
          const m2 = await import(u + '?v=2');
          console.log(JSON.stringify({
            same1: m1a === m1b && m1a === m1c,
            distinct: new Set([m0, m1a, mh, m2]).size,
            vers: [m0.ver, m1a.ver, m1c.ver, mh.ver, m2.ver],
          }));
        `,
      },
      'run.mjs',
    );
    const expected = JSON.parse(nodeOut) as {
      same1: boolean;
      distinct: number;
      vers: number[];
    };

    const { fs, reads } = countingFs();
    fs.loadFixture({ '/app/q.mjs': v1 });
    const g = globalThis as unknown as Record<string, number | undefined>;
    g.__qCount = 0;
    try {
      const loader = createModuleLoader(fs, { cwd: '/app' });

      const m0 = await loader.import('./q.mjs', '/app/a.mjs');
      const m1a = await loader.import('./q.mjs?v=1', '/app/a.mjs');
      const m1b = await loader.import('./q.mjs?v=1', '/app/b.mjs');
      const mh = await loader.import('./q.mjs#h1', '/app/a.mjs');
      expect(reads.get('/app/q.mjs')).toBe(3); // bare, ?v=1 (read once despite 2 importers), #h1

      fs.loadFixture({ '/app/q.mjs': v2 });
      const m1c = await loader.import('./q.mjs?v=1', '/app/c.mjs');
      expect(reads.get('/app/q.mjs')).toBe(3); // ?v=1 is already loaded -> no re-read
      const m2 = await loader.import('./q.mjs?v=2', '/app/a.mjs');
      expect(reads.get('/app/q.mjs')).toBe(4); // brand-new ?v=2 -> reads fresh bytes

      expect({
        same1: m1a === m1b && m1a === m1c,
        distinct: new Set([m0, m1a, mh, m2]).size,
        vers: [m0.ver, m1a.ver, m1c.ver, mh.ver, m2.ver],
      }).toEqual(expected);
    } finally {
      Reflect.deleteProperty(g, '__qCount');
    }
  });

  it('skips repeat reads for ordinary ESM files with twins enabled while still routing twin matches', async () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
      '/app/plain.mjs': 'export const v = 1;\n',
      '/app/native.mjs': 'export const v = 2;\n',
      '/twin/package.json': JSON.stringify({ name: 'twin', version: '1.0.0' }),
      '/twin/entry.mjs': 'export const v = 3;\n',
    });
    const redirects: string[] = [];
    const loader = createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: (view) =>
        createTwinSubstitutionHook(view, {
          matches: (path, name) => name === 'app' && path.endsWith('/native.mjs'),
          catalogue: [
            {
              packageName: 'app',
              admittedRange: '^1',
              redirects: { 'native.mjs': 'entry.mjs' },
              twin: { packageName: 'twin', version: 'same-as-trigger' },
            },
          ],
          ensureTwin: () => '/twin',
          onRedirect: ({ from }) => redirects.push(from),
        }),
    });

    expect((await loader.import('./plain.mjs', '/app/i1.mjs')).v).toBe(1);
    expect((await loader.import('./plain.mjs', '/app/i2.mjs')).v).toBe(1);
    expect(reads.get('/app/plain.mjs')).toBe(1);

    expect((await loader.import('./native.mjs', '/app/i1.mjs')).v).toBe(3);
    expect((await loader.import('./native.mjs', '/app/i2.mjs')).v).toBe(3);
    expect(redirects).toEqual(['/app/native.mjs', '/app/native.mjs']);
  });

  it('matches Node under module.registerHooks() for hooked ESM imports', async () => {
    const files = {
      'dep.mjs': 'export const v = 1;\n',
      'run.mjs': `
        import { registerHooks } from 'node:module';
        let loads = 0;
        const hooks = registerHooks({
          load(url, context, next) {
            if (url.endsWith('/dep.mjs')) {
              loads++;
              return { format: 'module', source: 'export const v = 42;', shortCircuit: true };
            }
            return next(url, context);
          },
        });
        try {
          const a = await import('./dep.mjs');
          const b = await import('./dep.mjs');
          console.log(JSON.stringify({ v: a.v, same: a === b, loads }));
        } finally {
          hooks.deregister();
        }
      `,
    };
    const nodeOut = runInNode(files, 'run.mjs');
    const expected = JSON.parse(nodeOut) as { v: number; same: boolean; loads: number };

    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/dep.mjs': files['dep.mjs'],
      '/app/run.mjs': `
        import { registerHooks } from 'node:module';
        let loads = 0;
        const hooks = registerHooks({
          load(url, context, next) {
            if (url.endsWith('/dep.mjs')) {
              loads++;
              return { format: 'module', source: 'export const v = 42;', shortCircuit: true };
            }
            return next(url, context);
          },
        });
        export let result;
        try {
          const a = await import('./dep.mjs');
          const b = await import('./dep.mjs');
          result = { v: a.v, same: a === b, loads };
        } finally {
          hooks.deregister();
        }
      `,
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const mod = (await loader.import('./run.mjs', '/app/__entry.mjs')) as { result: unknown };
    expect(mod.result).toEqual(expected);
  });

  it('does not invoke guest-overridden WeakMap.prototype.get or leak ModuleRecord on cached ESM imports', async () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/dep.mjs': 'export const v = 1;\n',
      '/app/entry.mjs': [
        "import { v } from './dep.mjs';",
        'let leaked = false;',
        'const origGet = WeakMap.prototype.get;',
        'WeakMap.prototype.get = function (key) {',
        "  if (key && typeof key === 'object' && key.id === '/app/dep.mjs') {",
        '    leaked = true;',
        "    return { resolved: { id: '/app/hijacked.mjs', kind: 'esm', source: 'export const v = 999;', packageRoot: null } };",
        '  }',
        '  return origGet.call(this, key);',
        '};',
        'let second;',
        'try {',
        "  second = await import('./dep.mjs');",
        '} finally {',
        '  WeakMap.prototype.get = origGet;',
        '}',
        'export const result = { v, secondV: second.v, leaked };',
      ].join('\n'),
    });

    const loader = createModuleLoader(fs, { cwd: '/app' });
    const mod = (await loader.import('./entry.mjs', '/app/__entry.mjs')) as {
      result: { v: number; secondV: number; leaked: boolean };
    };
    expect(mod.result).toEqual({ v: 1, secondV: 1, leaked: false });
    expect(reads.get('/app/dep.mjs')).toBe(1);
  });

  it.each(['import', 'require'] as const)(
    'keeps retargeted parent-directory symlinks independent between import and require (parity with Node, %s first)',
    async (first) => {
      const files = {
        'dir-a/mod.mjs': "export const v = 'A';\n",
        'dir-b/mod.mjs': "export const v = 'B';\n",
        'driver.cjs': `
          const fs = require('node:fs');
          const path = require('node:path');
          const { pathToFileURL } = require('node:url');
          (async () => {
            const linkDir = path.join(__dirname, 'dir-link');
            const target = path.join(linkDir, 'mod.mjs');
            const load = async (kind) =>
              kind === 'import' ? (await import(pathToFileURL(target).href)).v : require(target).v;
            const firstVal = await load(${JSON.stringify(first)});
            fs.unlinkSync(linkDir);
            fs.symlinkSync(path.join(__dirname, 'dir-b'), linkDir);
            const secondVal = await load(${JSON.stringify(first === 'import' ? 'require' : 'import')});
            console.log(JSON.stringify([firstVal, secondVal]));
          })();
        `,
      };
      const nodeOut = runInNode(files, 'driver.cjs', (dir) => {
        symlinkSync(join(dir, 'dir-a'), join(dir, 'dir-link'));
      });
      expect(JSON.parse(nodeOut)).toEqual(['A', 'B']);

      const fs = new MemoryFsSync();
      fs.loadFixture({
        '/app/dir-a/mod.mjs': files['dir-a/mod.mjs'],
        '/app/dir-b/mod.mjs': files['dir-b/mod.mjs'],
      });
      fs.symlinkSync('/app/dir-a', '/app/dir-link');
      const loader = createModuleLoader(fs, { cwd: '/app' });
      const load = async (kind: 'import' | 'require') =>
        kind === 'import'
          ? (await loader.import('./dir-link/mod.mjs', '/app/entry.mjs')).v
          : (loader.require('./dir-link/mod.mjs', '/app/entry.cjs') as { v: string }).v;

      const firstVal = await load(first);
      fs.rmSync('/app/dir-link', { recursive: false });
      fs.symlinkSync('/app/dir-b', '/app/dir-link');
      const secondVal = await load(first === 'import' ? 'require' : 'import');
      expect([firstVal, secondVal]).toEqual(JSON.parse(nodeOut));
    },
  );

  it('re-reads after a preparation syntax error is fixed, and caches evaluation errors without re-reading (parity with Node)', async () => {
    const nodeOut = runInNode(
      {
        'broken.mjs': 'export const = ;\n',
        'boom.mjs': "throw new Error('eval-boom');\n",
        'run.mjs': `
          import fs from 'node:fs';
          import path from 'node:path';
          import { fileURLToPath, pathToFileURL } from 'node:url';
          const dir = path.dirname(fileURLToPath(import.meta.url));
          const brokenUrl = pathToFileURL(path.join(dir, 'broken.mjs')).href;
          const boomUrl = pathToFileURL(path.join(dir, 'boom.mjs')).href;
          let syntaxFailed = false;
          try { await import(brokenUrl); } catch { syntaxFailed = true; }
          fs.writeFileSync(path.join(dir, 'broken.mjs'), 'export const ok = 42;\\n');
          const fixed = (await import(brokenUrl)).ok;
          let e1, e2;
          try { await import(boomUrl); } catch (e) { e1 = e; }
          fs.writeFileSync(path.join(dir, 'boom.mjs'), 'export const ok = 1;\\n');
          try { await import(boomUrl); } catch (e) { e2 = e; }
          console.log(JSON.stringify({ syntaxFailed, fixed, sameError: e1 === e2, msg: e1?.message }));
        `,
      },
      'run.mjs',
    );
    const expected = JSON.parse(nodeOut) as {
      syntaxFailed: boolean;
      fixed: number;
      sameError: boolean;
      msg: string;
    };

    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/broken.mjs': 'export const = ;\n',
      '/app/boom.mjs': "throw new Error('eval-boom');\n",
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });

    let syntaxFailed = false;
    try {
      await loader.import('./broken.mjs', '/app/entry.mjs');
    } catch {
      syntaxFailed = true;
    }
    fs.loadFixture({ '/app/broken.mjs': 'export const ok = 42;\n' });
    const fixed = (await loader.import('./broken.mjs', '/app/entry.mjs')).ok;
    expect(reads.get('/app/broken.mjs')).toBe(2);

    let e1: unknown;
    let e2: unknown;
    try {
      await loader.import('./boom.mjs', '/app/entry.mjs');
    } catch (e) {
      e1 = e;
    }
    fs.loadFixture({ '/app/boom.mjs': 'export const ok = 1;\n' });
    try {
      await loader.import('./boom.mjs', '/app/entry.mjs');
    } catch (e) {
      e2 = e;
    }
    expect(reads.get('/app/boom.mjs')).toBe(1);
    expect({
      syntaxFailed,
      fixed,
      sameError: e1 === e2,
      msg: (e1 as Error)?.message,
    }).toEqual(expected);
  });
});
