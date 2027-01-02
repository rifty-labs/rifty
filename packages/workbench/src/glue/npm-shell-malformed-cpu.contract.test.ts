/**
 * `npm install` in the Workbench shell, an optional package with `cpu: [1]`: npm 11.21.3 leaves it
 * out and exits 0 (`installer-malformed-cpu.parity.test.ts`); so does the shell, lock and stamp kept.
 */
import { gzipSync } from 'node:zlib';
import { RegistryClient, computeIntegrity } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { installStampPath } from './install-stamp.ts';
import { createTestNpmPackageAcquisitionAuthority } from './npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from './npm-shell-command.ts';

const ROOT = '/project';
const UPSTREAM = 'https://upstream-fixture.test';

/** A gzipped ustar holding only `package/package.json`. */
function tarballOf(manifest: object): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(manifest));
  const header = new Uint8Array(512);
  const put = (text: string, at: number) => header.set(new TextEncoder().encode(text), at);
  put('package/package.json', 0);
  put('0000644', 100);
  put(body.length.toString(8).padStart(11, '0'), 124);
  put('        ', 148);
  put('0', 156);
  put('ustar\u000000', 257);
  put(
    header
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, '0'),
    148,
  );
  const tar = new Uint8Array(512 + Math.ceil(body.length / 512) * 512 + 1024);
  tar.set(header);
  tar.set(body, 512);
  return new Uint8Array(gzipSync(tar));
}

it('an optional package with `cpu: [1]` is left out; the install exits 0 with its lock and stamp', async () => {
  const manifest = { name: 'odd-cpu', version: '1.0.0', cpu: [1] };
  const tarball = tarballOf(manifest);
  const dist = {
    tarball: `${UPSTREAM}/odd-cpu/-/odd-cpu-1.0.0.tgz`,
    integrity: await computeIntegrity(tarball),
  };
  const registry = new RegistryClient({
    baseUrl: UPSTREAM,
    maxRetries: 0,
    fetch: async (input) => {
      const path = new URL(input).pathname;
      if (path === '/odd-cpu/-/odd-cpu-1.0.0.tgz') return new Response(new Uint8Array(tarball));
      if (path !== '/odd-cpu') throw new Error(`Unexpected registry request ${path}`);
      const versions = { '1.0.0': { ...manifest, dist } };
      return Response.json({ name: 'odd-cpu', 'dist-tags': { latest: '1.0.0' }, versions });
    },
  });
  const pair = createMemoryFs();
  await pair.vfs.mkdir(ROOT, { recursive: true });
  const project = { name: 'app', version: '1.0.0', optionalDependencies: { 'odd-cpu': '1.0.0' } };
  await pair.vfs.writeFile(`${ROOT}/package.json`, `${JSON.stringify(project)}\n`);
  const base = { vfs: pair.vfs, registry, runtimeTier: 'coi' as const };
  const packages = createTestNpmPackageAcquisitionAuthority(base);
  const shell = new Shell({ cwd: ROOT, fileSystem: pair.fsSync });
  shell.registerCommand(
    'npm',
    createNpmShellCommand({ ...base, packageAcquisitionAuthority: packages }),
  );
  try {
    const run = await shell.run('npm install');
    expect(run.stderr).not.toContain('install failed');
    expect(run.exitCode).toBe(0);
    expect(await pair.vfs.exists(`${ROOT}/node_modules/odd-cpu`)).toBe(false);
    const lock = JSON.parse(await pair.vfs.readFileText(`${ROOT}/package-lock.json`)) as {
      packages: Record<string, { cpu?: unknown; optional?: boolean }>;
    };
    expect(lock.packages['node_modules/odd-cpu']).toMatchObject({ cpu: [1], optional: true });
    expect(await pair.vfs.exists(installStampPath(ROOT))).toBe(true);
  } finally {
    await packages.quiesce();
  }
}, 60_000);
