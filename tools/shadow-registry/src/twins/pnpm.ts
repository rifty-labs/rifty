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

const VALUED = /^(?:-C|--dir|-F|--filter|--reporter|--loglevel|--pm-on-fail)$/;
/** The word after them is a package, not a script or a program. */
const OF_PACKAGES =
  /^(?:add|install|i|remove|rm|uninstall|un|update|up|upgrade|outdated|why|list|ls|link|ln|rebuild|rb|publish)$/;

/**
 * pnpm's own options, up to where a script's or a program's begin (pnpm 12.31.0): after the word that
 * follows the command (`run v`, `exec tsc`), or the command where that is the script (`test`).
 */
function ownOptions(args: readonly string[]): readonly string[] {
  let command = false;
  for (const [i, arg] of args.entries()) {
    if (arg === '--') return args.slice(0, i);
    if (arg.startsWith('-') || VALUED.test(args[i - 1] ?? '')) continue;
    if (command || /^(?:test|tst?|start|stop)$/.test(arg)) return args.slice(0, i);
    if (OF_PACKAGES.test(arg)) return args;
    command = true;
  }
  return args;
}

/** Where pnpm looks for `packageManager`: the workspace's root, or the directory it is started for. */
function manifestDir(fs: FsSync, options: readonly string[], cwd: string): string {
  let start = cwd;
  for (const [i, arg] of options.entries()) {
    const joined = /^(?:-C=?|--dir=)(.+)$/.exec(arg)?.[1];
    const dir = joined ?? (/^(?:-C|--dir)$/.test(arg) ? options[i + 1] : undefined);
    if (dir) start = normalizePath(dir.startsWith('/') ? dir : `${cwd}/${dir}`);
  }
  for (let dir = start; ; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    if (fs.statSyncOrNull(`${dir}/pnpm-workspace.yaml`)?.isFile) return dir;
    if (dir === '') return start;
  }
}

/** Whether pnpm switches to the pinned version: `pmOnFail` is `download` (its default). */
function switches(options: readonly string[], env: NodeJS.ProcessEnv, workspace: string): boolean {
  const flag = /^--(?:config\.)?(?:pm-on-fail|pmOnFail)(?:=(.*))?$/;
  const at = options.findIndex((arg) => flag.test(arg));
  const said = at < 0 ? undefined : (flag.exec(options[at]!)?.[1] ?? options[at + 1]);
  const mode = [said, env.pnpm_config_pm_on_fail, env.PNPM_CONFIG_PM_ON_FAIL].find((value) =>
    /^(?:download|ignore|warn|error)$/.test(value ?? ''),
  );
  if (mode !== undefined) return mode === 'download';
  const older = 'npm_config_manage_package_manager_versions';
  return (
    ![older, `p${older}`]
      .flatMap((name) => [env[name], env[name.toUpperCase()]])
      .some((value) => /^(?:false|0)$/i.test(value ?? '')) &&
    !/^[{\s]*(['"]?)pmOnFail\1\s*:\s*['"]?(?:ignore|warn|error)\b/m.test(workspace)
  );
}

/** Its WebAssembly build is threads over one memory. */
export function assertPnpmMemory(own: string): void {
  if (typeof SharedArrayBuffer === 'undefined')
    throw new NotImplementedError(
      `pnpm@${own}`,
      'pnpm 12 is a native program; its WebAssembly build needs shared memory, which a page has only with cross-origin isolation',
    );
}

/** The pnpm 12 a program at `own` is to run: the one its project pins, as pnpm itself switches to. */
export function pinnedPnpm(
  fs: FsSync,
  own: string,
  { argv, env, cwd }: Pick<NodeJS.Process, 'argv' | 'env' | 'cwd'>,
): string {
  const options = ownOptions(argv.slice(2));
  const dir = manifestDir(fs, options, cwd());
  const manages = switches(options, env, text(fs, `${dir}/pnpm-workspace.yaml`) ?? '');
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
  // An installed one: a project of that name has an installer of its own.
  if (!dir?.endsWith('/node_modules/pnpm') || id !== `${dir}/install.js`) return;
  try {
    const pkg = JSON.parse(text(fs, `${dir}/package.json`) ?? 'null');
    if (
      pkg?.name === 'pnpm' &&
      typeof pkg.version === 'string' &&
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
 * `@pnpm/wasm`'s entry, which only a redirect leads to; the scope it is in has no name. Its program
 * sometimes ends by a fault of its own (`memory access out of bounds` while an install runs inside
 * `pnpm run`; met on Node 24.16.0 too), told there by wasm frames alone.
 */
export function pnpmSource(path: string, _scope: unknown, source: string): string | undefined {
  if (!path.endsWith('/dist/pnpm.mjs')) return;
  return source.replace(
    RUN,
    (run) => `try {
  ${run}
} catch (error) {
  if (error?.name !== 'RuntimeError') throw error;
  const { readFileSync } = await import('node:fs');
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  console.error(\`pnpm \${version} crashed: \${error.message} in its WebAssembly build. The fault is in pnpm itself, Node has it too. What it was doing is not finished: run the command again.\`);
  process.exitCode = 1;
}`,
  );
}
