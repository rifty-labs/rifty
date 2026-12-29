import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Lockfile, RegistryClient, install } from '@riftydev/npm-client';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inputFixture,
  registryFixture,
  registryUrl,
} from '../../../../tests/integration/fixtures/registry/rollup-companions/fixture.mjs';
import { produceDependencySnapshot } from '../index.ts';

const companion = 'node_modules/@rollup/wasm-node';
const estree = 'node_modules/@types/estree';
/** Only the twin asks for it: Rollup 4.67.5+ no longer does. */
const lzmaName = '@napi-rs/lzma-linux-x64-gnu';
const lzma = `node_modules/${lzmaName}`;
const directories: string[] = [];
type InputName = Parameters<typeof inputFixture>[0];

const onDisk = (root: string, path: string) =>
  access(join(root, 'payload', path)).then(
    () => true,
    () => false,
  );

/** Its refusal; a snapshot made anyway is not printed whole. */
const refusal = (options: Parameters<typeof produceDependencySnapshot>[0]) =>
  produceDependencySnapshot(options).then(
    () => 'produced',
    (error: Error) => error.message,
  );

async function prepare(name: InputName, mutate?: (lock: Lockfile) => void) {
  const input = await inputFixture(name === 'retained' ? 'root' : name);
  let lock = JSON.parse(input.packageLockText) as Lockfile;
  const http = await registryFixture();
  vi.stubGlobal('fetch', http.fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  if (name === 'retained') {
    const { vfs } = createMemoryFs();
    await vfs.mkdir('/project', { recursive: true });
    await vfs.writeFile('/project/package.json', input.packageJsonText);
    await vfs.writeFile('/project/package-lock.json', input.packageLockText);
    lock = (
      await install({
        vfs,
        cwd: '/project',
        registry: new RegistryClient({ baseUrl: registryUrl, fetch: http.fetch, maxRetries: 0 }),
      })
    ).lockfile;
    http.requests.length = 0;
  }
  mutate?.(lock);
  return {
    lock,
    http,
    options: {
      ...input,
      packageLockText: JSON.stringify(lock),
      registryUrl,
      templateId: `companion-${name}`,
    },
  };
}

function identity(lock: Lockfile, path: string) {
  const entry = lock.packages[path];
  if (!entry) throw new Error(`Expected output lock pin ${path}`);
  return { version: entry.version, resolved: entry.resolved, integrity: entry.integrity };
}

async function extract(archive: Uint8Array) {
  const root = await mkdtemp(join(tmpdir(), 'rifty-companion-producer-'));
  directories.push(root);
  const archivePath = join(root, 'snapshot.tar.gz');
  await writeFile(archivePath, archive);
  execFileSync('tar', ['-xzf', archivePath, '-C', root]);
  const lock = JSON.parse(
    await readFile(join(root, 'payload/package-lock.json'), 'utf8'),
  ) as Lockfile;
  return { root, lock };
}

/** Execute the acquired WASM parser and generated bundle, using real Node. */
async function executeRollup(root: string, triggerPath: string) {
  await writeFile(join(root, 'entry.mjs'), 'export const answer = 6 * 7;\n');
  const script = `
    const { createRequire } = require('node:module');
    const { writeFileSync } = require('node:fs');
    const { resolve } = require('node:path');
    const source = createRequire(resolve('payload', ${JSON.stringify(triggerPath)}, 'package.json'));
    (async () => {
      const bundle = await source('./dist/rollup.js').rollup({ input: resolve('entry.mjs') });
      const { output } = await bundle.generate({ format: 'cjs' });
      writeFileSync('answer.cjs', output[0].code);
      console.log(JSON.stringify({
        answer: require(resolve('answer.cjs')).answer,
        companionVersion: source('@rollup/wasm-node/package.json').version,
      }));
      await bundle.close();
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  return JSON.parse(
    execFileSync(process.execPath, ['--eval', script], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    }),
  ) as { answer: number; companionVersion: string };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(
    directories.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

// Hang guard, not a speed oracle: each row's cost is its own install + tar/gzip (+ real Node
// Rollup), no file setup to hoist (first-row warm-up ~6% locally). A CI job lands on one of
// three VM classes (EPYC 9V45 / 9V74 / 7763; a 7763 job ≈ ×1.45 slower per phase); no product
// change. CI `run`-job maxima, 21 jobs 2026-12-06 07:30Z+ (7763 jobs among them):
// sibling-drift 5.2 s (2 timeouts at the 5000 ms default, cut there; worst seen ≈ 5.4 s;
// 5.1–5.6 s locally at CPUQuota 50%), retained rows 3.0/3.5/3.9 s, refusals 2.4 s.
// VM mix, not code: sibling-drift CI max before 3.8s (main to 2026-12-06 06:35Z), after 5.2s
// (07:30Z+). 12 s ≥ 2× 5.6 s; the nested row keeps its own.
const ROW_BUDGET = { timeout: 12_000 };

describe('public producer admits only actual declared companion acquisitions', ROW_BUDGET, () => {
  it('[fault: sibling-drift] produces executable Rollup from the caller ordinary npm lock', async () => {
    const { options, lock, http } = await prepare('root');
    const snapshot = await produceDependencySnapshot(options);
    const output = await extract(snapshot.archive);
    for (const path of Object.keys(output.lock.packages)) {
      if (path === '' || path === companion) continue;
      expect(identity(output.lock, path)).toEqual(identity(lock, path));
    }
    expect(output.lock.packages[companion]?.version).toBe('4.63.1');
    expect(await executeRollup(output.root, 'node_modules/rollup')).toEqual({
      answer: 42,
      companionVersion: '4.63.1',
    });
    expect(
      http.requests
        .filter(({ url }) => !url.endsWith('.tgz'))
        .map(({ url }) => decodeURIComponent(new URL(url).pathname)),
    ).toEqual(['/@rollup/wasm-node']);
  });

  it('[fault: lossy-aggregate] refuses a changed retained companion identity after trigger pin drift', async () => {
    const older = JSON.parse((await inputFixture('conflict')).packageLockText) as Lockfile;
    const { options } = await prepare('retained', (lock) => {
      // A retained source pin is never replaceable merely because the current
      // declared companion requires a different version at the same path.
      lock.packages[companion] = { ...older.packages[companion]! };
    });
    await expect(produceDependencySnapshot(options)).rejects.toThrow(
      'Dependency snapshot requires a caller lockfile pin for node_modules/@rollup/wasm-node',
    );
  });

  it.each(['integrity', 'resolved'] as const)(
    'retains an existing caller companion %s instead of replacing it from metadata',
    async (field) => {
      const original = await registryFixture();
      const retainedUrl = `${registryUrl}/retained-wasm-node-4.63.1.tgz`;
      const bytes = original.tarball('@rollup/wasm-node', '4.63.1');
      const state = await prepare('retained', (lock) => {
        lock.packages[companion]![field] =
          field === 'resolved'
            ? retainedUrl
            : `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
      });
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === retainedUrl) return new Response(new Uint8Array(bytes).buffer);
        return state.http.fetch(input, init);
      });
      const output = await extract((await produceDependencySnapshot(state.options)).archive);
      expect(identity(output.lock, companion)).toEqual(identity(state.lock, companion));
      expect(state.http.requests.filter(({ url }) => !url.endsWith('.tgz'))).toEqual([]);
      if (field === 'integrity') {
        expect(await executeRollup(output.root, 'node_modules/rollup')).toEqual({
          answer: 42,
          companionVersion: '4.63.1',
        });
      }
    },
  );

  it('[fault: corrupt-input] refuses a missing ordinary dependency of the retained trigger', async () => {
    const { options } = await prepare('root', (lock) => {
      Reflect.deleteProperty(lock.packages, estree);
    });
    await expect(produceDependencySnapshot(options)).rejects.toThrow(
      'Dependency snapshot requires a caller lockfile pin for node_modules/@types/estree',
    );
  });

  it('[fault: provenance-lie] does not let a companion authorize its unpinned ordinary child', async () => {
    const { options } = await prepare('root', (lock) => {
      // Remove the caller's ordinary source edge and pin; original WASM metadata
      // still requires @types/estree. Only this intentional lock fault is changed.
      Reflect.deleteProperty(lock.packages['node_modules/rollup']!.dependencies!, '@types/estree');
      Reflect.deleteProperty(lock.packages, estree);
    });
    await expect(produceDependencySnapshot(options)).rejects.toThrow(
      'Dependency snapshot requires a caller lockfile pin for node_modules/@types/estree',
    );
  });

  it('links the `rollup` command npm gives a project with both Rollup and its companion', async () => {
    const state = await prepare('root');
    const input = await inputFixture('retained');
    const output = await extract(
      (await produceDependencySnapshot({ ...state.options, ...input })).archive,
    );
    expect(await readlink(join(output.root, 'payload/node_modules/.bin/rollup'))).toBe(
      '../@rollup/wasm-node/dist/bin/rollup',
    );
  });

  it('[fault: lossy-aggregate] preserves nested caller pins while adding only declared companions', async () => {
    const { options, lock } = await prepare('nested');
    const output = await extract((await produceDependencySnapshot(options)).archive);
    // Where npm puts what the nested rollup needs: beside it.
    const nestedCompanion = `node_modules/vite/${companion}`;
    const additions = Object.keys(output.lock.packages).filter((path) => !lock.packages[path]);
    expect(additions.sort()).toEqual(
      [companion, 'node_modules/esbuild-wasm', nestedCompanion].sort(),
    );
    for (const [path, entry] of Object.entries(lock.packages)) {
      const npmOptional = (entry as typeof entry & { readonly optional?: boolean }).optional;
      if (path === '' || npmOptional || path === 'node_modules/esbuild') continue;
      expect(identity(output.lock, path)).toEqual(identity(lock, path));
    }
    expect(output.lock.packages[companion]?.version).toBe('4.42.0');
    expect(output.lock.packages[nestedCompanion]?.version).toBe('4.63.1');
    expect(await executeRollup(output.root, 'node_modules/rollup')).toEqual({
      answer: 42,
      companionVersion: '4.42.0',
    });
    expect(await executeRollup(output.root, 'node_modules/vite/node_modules/rollup')).toEqual({
      answer: 42,
      companionVersion: '4.63.1',
    });
  }, 90_000);

  it('[fault: sibling-drift] admits the optional native package only the twin asks for, not on disk', async () => {
    const { options, lock } = await prepare('twin-optional');
    const output = await extract((await produceDependencySnapshot(options)).archive);
    const additions = Object.keys(output.lock.packages).filter((path) => !lock.packages[path]);
    expect(additions.sort()).toEqual([lzma, companion]);
    for (const path of Object.keys(lock.packages))
      if (path !== '') expect(identity(output.lock, path)).toEqual(identity(lock, path));
    // npm's own entry for the twin's request (its published manifest names exactly 1.5.3).
    expect(output.lock.packages[lzma]).toMatchObject({
      version: '1.5.3',
      resolved:
        'https://registry.npmjs.org/@napi-rs/lzma-linux-x64-gnu/-/lzma-linux-x64-gnu-1.5.3.tgz',
      integrity:
        'sha512-cqF0sRTngwVgnH0y7OV/5zWKWZomMYY71t3gzjtmJou4oPoWQHjxmO1Jo5E3GqUg2bPk+Fp3DcRw1xLAeKs1cg==',
      optional: true,
    });
    expect(await onDisk(output.root, lzma)).toBe(false);
    expect(await executeRollup(output.root, 'node_modules/rollup')).toEqual({
      answer: 42,
      companionVersion: '4.71.1',
    });
  });

  it('keeps the esbuild the caller pins, 0.28.2, and adds its twin alone', async () => {
    const { options, lock, http } = await prepare('repick');
    const bytes = await readFile(
      new URL(
        '../../../../tests/integration/fixtures/registry/esbuild-upstream/esbuild-wasm-0.28.2.tgz',
        import.meta.url,
      ),
    );
    const tarball = `${registryUrl}/esbuild-wasm/-/esbuild-wasm-0.28.2.tgz`;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === tarball) return new Response(new Uint8Array(bytes));
      const response = await http.fetch(input, init);
      if (!url.endsWith('/esbuild-wasm')) return response;
      const twin = await response.json();
      const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
      const dist = { tarball, integrity };
      twin.versions['0.28.2'] = { ...twin.versions['0.28.0'], version: '0.28.2', dist };
      return Response.json(twin);
    });
    const output = await extract((await produceDependencySnapshot(options)).archive);
    const additions = Object.keys(output.lock.packages).filter((path) => !lock.packages[path]);
    expect(additions).toEqual(['node_modules/esbuild-wasm']);
    for (const name of ['esbuild', 'esbuild-wasm'])
      expect(output.lock.packages[`node_modules/${name}`]?.version).toBe('0.28.2');
  });

  it('[fault: provenance-lie] an optional package not on disk that a caller package also asks for needs a caller pin', async () => {
    const { options } = await prepare('twin-optional', (lock) => {
      // Rollup and its twin both ask for fsevents; the caller's pin is gone.
      Reflect.deleteProperty(lock.packages, 'node_modules/fsevents');
    });
    expect(await refusal(options)).toContain(
      'Dependency snapshot requires a caller lockfile pin for node_modules/fsevents',
    );
  });

  it('[fault: provenance-lie] an entry not on disk that the project root also asks for needs a caller pin', async () => {
    const requests = { [lzmaName]: '1.5.3' };
    const { options } = await prepare('twin-optional', (lock) => {
      lock.packages['']!.optionalDependencies = requests;
    });
    const manifest = { ...JSON.parse(options.packageJsonText), optionalDependencies: requests };
    expect(await refusal({ ...options, packageJsonText: JSON.stringify(manifest) })).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${lzma}`,
    );
  });

  it('[fault: provenance-lie] an entry not on disk that a caller package asks for as an optional peer needs a caller pin', async () => {
    const { options } = await prepare('twin-optional', (lock) => {
      Object.assign(lock.packages[estree]!, {
        peerDependencies: { [lzmaName]: '1.5.3' },
        peerDependenciesMeta: { [lzmaName]: { optional: true } },
      });
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${lzma}`,
    );
  });

  it('[fault: provenance-lie] an entry not on disk that a caller package off disk asks for needs a caller pin', async () => {
    const { options } = await prepare('twin-optional', (lock) => {
      // darwin-only fsevents is inert here, yet the caller's.
      lock.packages['node_modules/fsevents']!.dependencies = {
        [lzmaName]: '1.5.3',
      };
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${lzma}`,
    );
  });

  it('[fault: provenance-lie] what only the twin asks for needs a caller pin when the project asks for the twin too', async () => {
    // npm's own entry for the twin, as the producer writes it for this project.
    const { lock: made } = await extract(
      (await produceDependencySnapshot((await prepare('twin-optional')).options)).archive,
    );
    const asked = { '@rollup/wasm-node': '4.71.1' };
    const { options } = await prepare('twin-optional', (lock) => {
      Object.assign(lock.packages['']!.dependencies!, asked);
      lock.packages[companion] = { ...made.packages[companion]! };
      Reflect.deleteProperty(lock.packages[companion]!, 'peer');
    });
    const manifest = JSON.parse(options.packageJsonText);
    Object.assign(manifest.dependencies, asked);
    expect(await refusal({ ...options, packageJsonText: JSON.stringify(manifest) })).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${lzma}`,
    );
  });

  it('[fault: provenance-lie] what only a twin-only entry asks for needs a caller pin', async () => {
    const platform = 'node_modules/@esbuild/linux-x64';
    const { options, http } = await prepare('twin-optional');
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const response = await http.fetch(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (decodeURIComponent(new URL(url).pathname) !== `/${lzmaName}`) return response;
      // The registry gives the twin's optional package a dependency of its own.
      const answer = await response.json();
      answer.versions['1.5.3'].dependencies = { '@esbuild/linux-x64': '0.28.0' };
      return Response.json(answer);
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${platform}`,
    );
  });

  it('[fault: provenance-lie] a platform package of a substituted esbuild the caller does not pin needs a caller pin', async () => {
    const platform = 'node_modules/@esbuild/linux-x64';
    const { options } = await prepare('nested', (lock) => {
      // No pin is no other version: nothing says rifty picked it.
      Reflect.deleteProperty(lock.packages, 'node_modules/esbuild');
      Reflect.deleteProperty(lock.packages, platform);
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${platform}`,
    );
  });

  it('[fault: corrupt-input] a caller pin where only the twin asks is still compared exactly', async () => {
    const older = JSON.parse((await inputFixture('root')).packageLockText) as Lockfile;
    const { options } = await prepare('twin-optional', (lock) => {
      // Rollup 4.63.1's own request: 1.5.1, where the twin asks for 1.5.3.
      lock.packages[lzma] = { ...older.packages[lzma]! };
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${lzma}`,
    );
  });

  it('[fault: provenance-lie] a platform package of the esbuild version the caller pins needs a caller pin', async () => {
    const platform = 'node_modules/@esbuild/linux-x64';
    const { options } = await prepare('nested', (lock) => {
      // esbuild 0.28.0 is the caller's own pick: what it asks for is the caller's tree.
      Reflect.deleteProperty(lock.packages, platform);
    });
    expect(await refusal(options)).toContain(
      `Dependency snapshot requires a caller lockfile pin for ${platform}`,
    );
  });

  it('[fault: corrupt-input] refuses changed retained companion bytes before emitting an artifact', async () => {
    const { options, http } = await prepare('retained');
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await http.fetch(input, init);
      if (!url.endsWith('/wasm-node-4.63.1.tgz')) return response;
      const bytes = new Uint8Array(await response.arrayBuffer());
      bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
      return new Response(bytes.buffer);
    });
    await expect(produceDependencySnapshot(options)).rejects.toThrow(/integrity/i);
  });
});
