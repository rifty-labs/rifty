import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { TARBALL_CACHE_ROOT, extractTarGz } from '@riftydev/npm-client';
import { finalizeToolchainInstallFiles } from '@riftydev/shadow-registry/runtime';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareDepSnapshotApplication } from './dep-snapshot-application.ts';
import type { DepSnapshot } from './dep-snapshot.ts';

// The check reads @emnapi/core 1.10.0's two CJS builds (real npm bytes) where the lock puts the
// package. Each case ran against the check that wrote every file into a throwaway tree; the
// outcomes below are that check's. Its store follows no link: a read through one is refused.
const ELINK = (path: string) =>
  new RegExp(`ELINK: /snapshot/node_modules/${path} is a symbolic link to follow`);
const READABLE = 'dist/emnapi-core.cjs.js';
const MINIFIED = 'dist/emnapi-core.cjs.min.js';
let raw: Record<string, Uint8Array>;
let prepared: Record<string, Uint8Array>;

beforeAll(async () => {
  const files = await extractTarGz(
    await readFile(new URL('../workers/test-fixtures/emnapi-core-1.10.0.tgz', import.meta.url)),
  );
  const pick = (from: (path: string) => Uint8Array | undefined) =>
    Object.fromEntries(
      [READABLE, MINIFIED].map((path) => {
        const bytes = from(path);
        if (bytes === undefined) throw new Error(`@emnapi/core 1.10.0 has no ${path}`);
        return [path, bytes];
      }),
    );
  raw = pick((path) => files[path]);
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/p/node_modules/@emnapi/core/dist', { recursive: true });
  fsSync.writeFileSync('/p/package-lock.json', new TextEncoder().encode(lock()));
  for (const [path, bytes] of Object.entries(raw))
    fsSync.writeFileSync(`/p/node_modules/@emnapi/core/${path}`, bytes);
  finalizeToolchainInstallFiles({ root: '/p', fs: fsSync });
  prepared = pick((path) => fsSync.readFileBytesSync(`/p/node_modules/@emnapi/core/${path}`));
  for (const path of [READABLE, MINIFIED])
    expect(prepared[path], 'the finalizer patches both builds').not.toEqual(raw[path]);
});

function lock(installPath = 'node_modules/@emnapi/core', entry: object = { version: '1.10.0' }) {
  return JSON.stringify({ lockfileVersion: 3, packages: { '': {}, [installPath]: entry } });
}

const under = (dir: string, files: Record<string, Uint8Array>) =>
  Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`${dir}/${path}`, bytes]));

function snapshot(
  lockfile: string,
  files: Record<string, Uint8Array>,
  links: Record<string, string> = {},
): DepSnapshot {
  const v2 = Object.keys(links).length > 0;
  return {
    version: 5,
    profile: 'frozen',
    templateId: 'targets',
    packageJsonText: '{"name":"targets"}',
    installArtifactIdentity: `sha256:${'0'.repeat(64)}`,
    deps: {},
    packages: 1,
    lockfile,
    tarballCache: { version: 1, root: TARBALL_CACHE_ROOT, files: [] },
    nodeModules: {
      version: v2 ? 2 : 1,
      root: '/workspace/node_modules',
      files: Object.entries(files).map(([path, bytes]) => ({
        path,
        encoding: 'base64',
        content: Buffer.from(bytes).toString('base64'),
      })),
      ...(v2
        ? { links: Object.entries(links).map(([path, target]) => ({ path, target })), modes: {} }
        : {}),
    },
  };
}

async function outcome(source: DepSnapshot): Promise<string> {
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/target', { recursive: true });
  return prepareDepSnapshotApplication(fsSync, '/target', source, {
    conflict: 'overwrite',
    flush: async () => undefined,
  }).then(
    () => 'admitted',
    (error: unknown) => String(error),
  );
}

describe('dependency snapshot preparation check', () => {
  const cases: [string, () => DepSnapshot, RegExp][] = [
    ['a malformed lock', () => snapshot('{broken', under('@emnapi/core', raw)), /JSON/],
    [
      'a lock entry without a version',
      () => snapshot(lock(undefined, { resolved: 'x' }), under('@emnapi/core', raw)),
      /@emnapi\/core lockfile entry has no exact version/,
    ],
    [
      'a locked package with no files',
      () => snapshot(lock(), {}),
      /@emnapi\/core patch failed: missing installed file/,
    ],
    ['an unprepared hoisted copy', () => snapshot(lock(), under('@emnapi/core', raw)), /rebake/],
    [
      'an unprepared nested copy',
      () =>
        snapshot(
          lock('node_modules/a/node_modules/@emnapi/core'),
          under('a/node_modules/@emnapi/core', raw),
        ),
      /rebake.*\/node_modules\/a\/node_modules\/@emnapi\/core\/dist/,
    ],
    [
      'an unprepared copy behind a package link',
      () => snapshot(lock(), under('.store/core', raw), { '@emnapi/core': '../.store/core' }),
      ELINK('@emnapi/core'),
    ],
    [
      'an unprepared copy behind a scope link',
      () => snapshot(lock(), under('.store/scope/core', raw), { '@emnapi': '.store/scope' }),
      ELINK('@emnapi'),
    ],
    [
      'unprepared files behind a chain of file links',
      () =>
        snapshot(lock(), under('.store', raw), {
          [`@emnapi/core/${READABLE}`]: '../../../.store/readable',
          '.store/readable': READABLE,
          [`@emnapi/core/${MINIFIED}`]: `../../../.store/${MINIFIED}`,
        }),
      ELINK(`@emnapi/core/${READABLE}`),
    ],
    [
      'a link loop where the package goes',
      () =>
        snapshot(lock(), under('.store/core', raw), {
          '@emnapi/core': 'loop',
          '@emnapi/loop': 'core',
        }),
      ELINK('@emnapi/core'),
    ],
    [
      'a prepared copy behind a package link',
      () => snapshot(lock(), under('.store/core', prepared), { '@emnapi/core': '../.store/core' }),
      ELINK('@emnapi/core'),
    ],
    ['an unsafe archive path', () => snapshot(lock(), { '../escape': new Uint8Array() }), /Unsafe/],
    [
      'a file beneath a link',
      () =>
        snapshot(lock(), { ...under('@emnapi/core', raw), 'l/f': new Uint8Array() }, { l: 'x' }),
      /link "l" is an ancestor of "l\/f"/,
    ],
  ];
  for (const [name, source, refusal] of cases)
    it(`refuses ${name}`, async () => expect(await outcome(source())).toMatch(refusal));

  const admitted: [string, () => DepSnapshot][] = [
    ['a prepared hoisted copy', () => snapshot(lock(), under('@emnapi/core', prepared))],
    ['unprepared files with no lock', () => snapshot('', under('@emnapi/core', raw))],
    [
      'unprepared files of a release the patch skips',
      () => snapshot(lock(undefined, { version: '1.9.0' }), under('@emnapi/core', raw)),
    ],
  ];
  for (const [name, source] of admitted)
    it(`admits ${name}`, async () => expect(await outcome(source())).toBe('admitted'));
});
