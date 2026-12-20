/**
 * Records Node's `dist` for the frontend-build scenario: real npm installs the vendored lock from
 * the registry (`.npmrc`), real Node runs `vite build`. Writes `frontend-build-node-dist.json`
 * with the inputs it pinned; the spec refuses a record whose inputs differ. Needs the network.
 * Two more builds for the zlib-less set: with `noCompressedSizeConfig`, and with the default
 * config where `zlib.gzip` throws rifty's absence error (a preload; Node's end of such a build).
 *   node --import tsx tests/no-coi/fixtures/frontend-build-node-dist.mts
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';
import {
  inputs,
  lockText,
  manifestText,
  noCompressedSizeConfig,
  sources,
} from './frontend-build-project.ts';

/** `zlib.gzip` as the zlib-less set has it: a call throws the absence error (ADR-0621 §3). */
const GZIP_THROWS = `const zlib = require('node:zlib');
class NotImplementedError extends Error {}
NotImplementedError.prototype.name = 'NotImplementedError';
zlib.gzip = function gzip() {
  throw new NotImplementedError("Not implemented: zlib.gzip (node:zlib is not in this sandbox: add the 'zlib' capability)");
};
require('node:module').syncBuiltinESMExports();
`;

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
  /** `dist/` as base64 by path, then removed for the next build. */
  const readDist = () => {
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
    rmSync(join(dir, 'dist'), { recursive: true });
    return dist;
  };
  run('npm', ['ci', '--no-audit', '--no-fund', '--registry', registryUpstream(process.env)]);
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
  const dist = readDist();
  for (const [path, text] of Object.entries(noCompressedSizeConfig))
    writeFileSync(join(dir, path), text);
  run(process.execPath, ['node_modules/vite/bin/vite.js', 'build']);
  const noCompressedSize = { dist: readDist() };
  for (const path of Object.keys(noCompressedSizeConfig)) rmSync(join(dir, path));
  writeFileSync(join(dir, 'gzip-throws.cjs'), GZIP_THROWS);
  const { FORCE_COLOR: _, ...env } = process.env;
  const failed = spawnSync(
    process.execPath,
    ['--require', './gzip-throws.cjs', 'node_modules/vite/bin/vite.js', 'build'],
    { cwd: dir, encoding: 'utf8', env: { ...env, NO_COLOR: '1' } },
  );
  const gzipThrows = {
    exitCode: failed.status,
    // Up to the stack, whose frames name the machine; the duration masked.
    stderr: failed.stderr
      .split('\n')
      .slice(
        0,
        failed.stderr.split('\n').findIndex((line) => /^\s+at /.test(line)),
      )
      .map((line) => line.replace(/ in (?:\d+ms|[\d.]+s)$/, ' in <time>')),
    dist: readDist(),
  };
  const version = (name: string) =>
    JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version;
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
    noCompressedSize,
    gzipThrows,
  };
  writeFileSync(
    fileURLToPath(new URL('./frontend-build-node-dist.json', import.meta.url)),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  console.log(JSON.stringify(record.recorded), Object.keys(dist));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
