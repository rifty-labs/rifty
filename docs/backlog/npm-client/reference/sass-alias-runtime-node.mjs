// Probe, not a lane test: the project of sass-alias-runtime-project.mjs under npm 11.21.3 (vendored tarball) and
// Node 24.16.0, packages from npm's default registry (real tarballs: package code runs). Writes
// sass-alias-runtime-node.out and npm's lock of each version (sass-alias-runtime-npm-lock-<v>.fixture, read by the spec).
// Run from the repo root, TMPDIR set (docs/process/rules/temp-files.md):
//   node docs/backlog/npm-client/reference/sass-alias-runtime-node.mjs
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, INSTALLS, LINES, block, manifest } from './sass-alias-runtime-project.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const C = fileURLToPath(new URL('../../../../', import.meta.url));
const T = process.env.TMPDIR;
if (!T || !existsSync(T)) throw new Error('set TMPDIR to an existing directory');
if (process.version !== 'v24.16.0')
  throw new Error(`Node 24.16.0 expected, got ${process.version}`);
const dir = mkdtempSync(join(T, 'sass-alias-runtime-'));
execFileSync('tar', [
  'xzf',
  `${C}tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz`,
  '-C',
  dir,
]);
const npmCli = join(dir, 'package/bin/npm-cli.js');
const env = {
  PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
  HOME: dir,
  TMPDIR: dir,
  npm_config_cache: join(dir, 'cache'),
  npm_config_userconfig: join(dir, 'npmrc'),
  npm_config_globalconfig: join(dir, 'global.npmrc'),
  npm_config_update_notifier: 'false',
};
// `npx` and `npm` of the lines: the vendored ones.
mkdirSync(join(dir, 'bin'));
for (const [name, cli] of [
  ['npm', 'npm-cli.js'],
  ['npx', 'npx-cli.js'],
])
  writeFileSync(
    join(dir, 'bin', name),
    `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'package/bin', cli)}" "$@"\n`,
    { mode: 0o755 },
  );
const sh = (line, cwd) =>
  new Promise((resolve) =>
    execFile(
      'sh',
      ['-c', line],
      { cwd, env, timeout: 180_000, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({
          line,
          exit: error ? Number(error.code ?? 1) : 0,
          stdout: stdout.replaceAll(cwd, '<project>'),
          stderr: stderr.replaceAll(cwd, '<project>'),
        }),
    ),
  );
const out = [
  `node ${process.version}, npm ${execFileSync(process.execPath, [npmCli, '--version'], { env, encoding: 'utf8' }).trim()}\n`,
];
try {
  for (const [index, { version, install, npmLock }] of INSTALLS.entries()) {
    const cwd = join(dir, `p${index}`);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), manifest(version));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(cwd, name), text);
    if (npmLock)
      copyFileSync(
        here(`sass-alias-runtime-npm-lock-${version}.fixture`),
        join(cwd, 'package-lock.json'),
      );
    const runs = [await sh(`${install} --no-audit --no-fund`, cwd)];
    if (!npmLock)
      copyFileSync(
        join(cwd, 'package-lock.json'),
        here(`sass-alias-runtime-npm-lock-${version}.fixture`),
      );
    for (const line of LINES) runs.push(await sh(line, cwd));
    out.push(
      block(`Node sass-embedded@${version}, ${install}${npmLock ? " on npm's lock" : ''}`, runs),
    );
  }
  writeFileSync(here('sass-alias-runtime-node.out'), out.join('\n'));
} finally {
  if (dir.startsWith(`${T}/sass-alias-runtime-`)) rmSync(dir, { recursive: true, force: true });
}
