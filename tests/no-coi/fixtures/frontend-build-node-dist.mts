/**
 * Records Node's `dist` for the frontend-build scenario: real npm installs the vendored lock from
 * the registry (`.npmrc`), real Node runs `vite build`. Writes `frontend-build-node-dist.json`
 * with the inputs it pinned; the spec refuses a record whose inputs differ. Needs the network.
 *   node --import tsx tests/no-coi/fixtures/frontend-build-node-dist.mts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';
import { inputs, lockText, manifestText, sources } from './frontend-build-project.ts';

const dir = mkdtempSync(join(tmpdir(), 'rifty-frontend-build-node-'));
try {
  for (const [path, text] of Object.entries({
    'package.json': manifestText,
    'package-lock.json': lockText,
    ...sources,
  })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const run = (cmd: string, args: string[]) =>
    execFileSync(cmd, args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, FORCE_COLOR: '0' },
    });
  run('npm', ['ci', '--no-audit', '--no-fund', '--registry', registryUpstream(process.env)]);
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
  const version = (name: string) =>
    JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version;
  const dist: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        dist[relative(join(dir, 'dist'), path).replaceAll('\\', '/')] =
          readFileSync(path).toString('base64');
    }
  };
  walk(join(dir, 'dist'));
  const record = {
    recorded: {
      node: process.version,
      npm: run('npm', ['--version']).trim(),
      platform: `${process.platform}-${process.arch}`,
      vite: version('vite'),
      rollup: version('rollup'),
      esbuild: version('esbuild'),
    },
    inputs: inputs(),
    dist,
  };
  writeFileSync(
    fileURLToPath(new URL('./frontend-build-node-dist.json', import.meta.url)),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  console.log(JSON.stringify(record.recorded), Object.keys(dist));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
