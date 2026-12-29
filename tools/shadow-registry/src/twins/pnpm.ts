import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';

/** From 12 on pnpm is a native binary; before, `bin/pnpm.mjs` is pnpm itself. */
export const hasNativePnpm = (version: string) => !/^(?:\d|1[01])\./.test(version);

/** The first release with `@pnpm/wasm`. */
const FIRST = '12.9.1';
const FIELD = /^pnpm@(\d+\.\d+\.\d+(?:-[^+]*)?)(?:\+.*)?$/;

const text = (fs: FsSync, path: string): string | undefined => {
  try {
    return new TextDecoder().decode(fs.readFileBytesSync(path));
  } catch {
    return;
  }
};

/** Where pnpm looks for `packageManager`: the workspace's root, or the directory it is started for. */
function manifestDir(fs: FsSync, args: readonly string[], cwd: string): string {
  let start = cwd;
  for (const [i, arg] of args.entries()) {
    const named = /^(?:-C|--dir)(?:=(.*))?$/.exec(arg);
    if (!named) continue;
    const dir = named[1] ?? args[i + 1];
    if (dir) start = normalizePath(dir.startsWith('/') ? dir : `${cwd}/${dir}`);
  }
  for (let dir = start; ; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    if (fs.statSyncOrNull(`${dir}/pnpm-workspace.yaml`)?.isFile) return dir;
    if (dir === '') return start;
  }
}

/** The pnpm 12 a program at `own` is to run: the one its project pins, as pnpm itself switches to. */
export function pinnedPnpm(
  fs: FsSync,
  own: string,
  { argv, env, cwd }: Pick<NodeJS.Process, 'argv' | 'env' | 'cwd'>,
): string {
  if (typeof SharedArrayBuffer === 'undefined')
    throw new NotImplementedError(
      `pnpm@${own}`,
      'pnpm 12 is a native program; its WebAssembly build needs shared memory, which a page has only with cross-origin isolation',
    );
  const dir = manifestDir(fs, argv.slice(2), cwd());
  const manages =
    env.npm_config_manage_package_manager_versions !== 'false' &&
    !/^\s*pmOnFail:\s*['"]?(?:ignore|warn|error)\b/m.test(
      text(fs, `${dir}/pnpm-workspace.yaml`) ?? '',
    );
  let field: unknown;
  try {
    field = manages && JSON.parse(text(fs, `${dir}/package.json`) ?? 'null')?.packageManager;
  } catch {
    // pnpm reports it.
  }
  const wanted = (typeof field === 'string' && FIELD.exec(field)?.[1]) || own;
  if (!hasNativePnpm(wanted))
    throw new NotImplementedError(
      `pnpm@${own}`,
      `this project pins pnpm ${wanted} (packageManager in ${dir}/package.json) and pnpm ${own} cannot switch to it here; run npx pnpm@${wanted}, or npm install -g pnpm@${wanted}`,
    );
  if (/^12\.(?:[0-8]|9\.0)(?:\D|$)/.test(wanted))
    throw new NotImplementedError(
      `pnpm@${wanted}`,
      wanted === own
        ? `pnpm publishes its WebAssembly build from ${FIRST} on; use that or a later one`
        : `this project pins it and pnpm publishes its WebAssembly build from ${FIRST} on; set "packageManager": "pnpm@${FIRST}" in ${dir}/package.json`,
    );
  if (!/^12\.\d+\.\d+$/.test(wanted))
    throw new NotImplementedError(
      `pnpm@${wanted}`,
      `${wanted === own ? '' : `${dir}/package.json pins pnpm ${wanted}, and `}rifty runs the releases of pnpm 12 alone, from ${FIRST} on; use one of them`,
    );
  return wanted;
}

/**
 * What `install.js` puts in place of the package's shell placeholders is the native binary; here a
 * program that runs pnpm: `bin/pnpm.mjs`, whose twin the loader has.
 */
const INSTALL = `import { rmSync, writeFileSync } from 'node:fs';
for (const [bin, entry] of [['pnpm', 'pnpm'], ['pn', 'pnpm'], ['pnpx', 'pnpx'], ['pnx', 'pnpx']]) {
  const path = new URL(bin, import.meta.url);
  rmSync(path, { force: true });
  writeFileSync(path, \`#!/usr/bin/env node\\nimport './bin/\${entry}.mjs';\\n\`, { mode: 0o755 });
}
`;

export function pnpmInstallMain(fs: FsSync, id: string, dir: string | null): string | undefined {
  if (!dir || id !== `${dir}/install.js`) return;
  try {
    const pkg = JSON.parse(text(fs, `${dir}/package.json`) ?? 'null');
    if (
      pkg?.name === 'pnpm' &&
      hasNativePnpm(pkg.version) &&
      pkg.scripts?.preinstall === 'node install.js'
    )
      return INSTALL;
  } catch {
    // An unreadable hint leaves the installer to itself.
  }
}

const RUN = /^process\.exitCode = await runWasm\(.*\)$/m;

/**
 * `@pnpm/wasm`'s entry. Its program sometimes ends by a fault of its own (`memory access out of bounds`
 * while an install runs inside `pnpm run`; met on Node 24.16.0 too), told there by wasm frames alone.
 */
export function pnpmSource(
  path: string,
  {
    dir,
    pkg,
  }: { readonly dir: string; readonly pkg: { readonly name?: string; readonly version?: string } },
  source: string,
): string | undefined {
  if (pkg.name !== '@pnpm/wasm' || path !== `${dir}/dist/pnpm.mjs`) return;
  return source.replace(
    RUN,
    (run) => `try {
  ${run}
} catch (error) {
  if (error?.name !== 'RuntimeError') throw error;
  console.error('pnpm ${pkg.version} crashed: ' + error.message + ' in its WebAssembly build. The fault is in pnpm itself, Node has it too. What it was doing is not finished: run the command again.');
  process.exitCode = 1;
}`,
  );
}
