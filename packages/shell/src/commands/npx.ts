import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { normalizePackageBin } from '@riftydev/npm-client/installed';
import type { FsSync, Vfs } from '@riftydev/vfs';
import { dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandResolution } from '../command-resolver.ts';
import type { BinExecutor, ShellOptions } from '../shell.ts';
import type { CommandContext, ShellCommand } from '../types.ts';

/** A string: the setting that chooses the packages, which npm's own npx answers then. Without a
 * `bin` there is none to start: only that is asked. */
export type NpxContext = (
  vfs: Vfs,
  ctx: CommandContext,
  bin: string | undefined,
  binDir: string | undefined,
  noInstall: boolean,
) => Promise<Started | number | string>;

type Started = Pick<CommandContext, 'cwd' | 'env'>;

/** A package's name alone: no version, no path, no URL. */
const PACKAGE_NAME = /^(?:@[^/@:\\]+\/)?[^./@:\\][^/@:\\]*$/u;

interface Manifest {
  readonly name?: unknown;
  readonly bin?: unknown;
  readonly directories?: { readonly bin?: unknown };
}

/** A broken one is no package to npm either. */
function readManifest(fs: FsSync, dir: string): Manifest | undefined {
  const file = joinPath(dir, 'package.json');
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(file))) ?? undefined;
  } catch {
    return undefined;
  }
}

const binsOf = ({ name, bin }: Manifest) =>
  normalizePackageBin(typeof name === 'string' ? name : undefined, bin) ?? {};

/** The package of that name in the project npm finds from `cwd`: its nearest package.json or node_modules. */
function installedPackage(fs: FsSync, name: string, cwd: string): Manifest | undefined {
  if (!PACKAGE_NAME.test(name)) return undefined;
  let root = normalizePath(cwd);
  const has = (entry: string) => fs.existsSync(joinPath(root, entry));
  while (root !== '/' && !has('package.json') && !has('node_modules')) root = joinPath(root, '..');
  // The project's own name or program comes first to npm.
  const project = readManifest(fs, root);
  if (project && (project.name === name || Object.hasOwn(binsOf(project), name))) return undefined;
  const found = readManifest(fs, joinPath(root, 'node_modules', name));
  // An alias (`"a": "npm:b"`) is `b` to npm.
  return found?.name === name ? found : undefined;
}

/** npm 11's `getBinFromManifest`: one program under any name, else the one named as the package. */
function packageBin(name: string, bins: Readonly<Record<string, string>>): string | undefined {
  if (new Set(Object.values(bins)).size === 1) return Object.keys(bins)[0];
  const own = name.slice(name.indexOf('/') + 1);
  return Object.hasOwn(bins, own) ? own : undefined;
}

/**
 * Local npm exec subset; resolution and execution keep their existing owners. `asSh`: the cwd and
 * environment a sh started with these has, npm's sh being what starts the program.
 * Loaded by the first `npx`: an import of the shell's own modules here would split its first chunk.
 */
export function npx(
  resolveBin: (name: string, cwd: string) => CommandResolution,
  fileSystem: () => FsSync,
  asyncFileSystem: () => Vfs,
  asSh: (given: Started) => Started,
  execute: BinExecutor | undefined,
  assertCommand: ShellOptions['assertCommand'],
  { npxPackages: packages, npxContext }: Pick<ShellOptions, 'npxPackages' | 'npxContext'>,
): ShellCommand {
  /** What this project has no program for: npm's own npx where the host has it. */
  const other = (feature: string, args: string[], ctx: CommandContext) => {
    if (packages === undefined) throw new NotImplementedError(feature);
    return packages(args, ctx);
  };
  return async (args, given) => {
    // A process starts in the physical directory, npm's own npx too; `PWD` stays the shell's.
    const ctx = { ...given, cwd: asSh({ cwd: given.cwd, env: {} }).cwd };
    const { cwd } = ctx;
    let index = 0;
    while (args[index] === '--no-install') index++;
    if (args[index] === '--') index++;
    else if (args[index]?.startsWith('-')) return other('shell.npx.options', args, ctx);
    const name = args[index++];
    if (!name) return other('shell.npx.interactive', args, ctx);
    const argv = args.slice(index);
    const bare = !/[@/\\:]/u.test(name);
    let bin = name;
    /** The packages a setting chooses, before what is wrong with the program here. */
    const started = async <T>(program: string | undefined, then: (script: Started) => T) => {
      // npm prepends the bin directory only on a direct hit, before package-name lookup.
      const binDir = program && name === bin ? dirname(program) : undefined;
      const script = npxContext
        ? await npxContext(
            asyncFileSystem(),
            ctx,
            program && bin,
            binDir,
            args[0] === '--no-install',
          )
        : { cwd, env: ctx.env };
      if (typeof script === 'number') return script;
      return typeof script === 'string' ? other(`npm.exec.${script}`, args, ctx) : then(script);
    };
    const fail = (text: string, code: number) =>
      started(undefined, () => {
        ctx.stderr.write(text);
        return code;
      });
    let selected: CommandResolution = bare
      ? resolveBin(name, cwd)
      : { kind: 'miss', reason: 'bare' };
    if (selected.kind !== 'file') {
      const found = installedPackage(fileSystem(), name, cwd);
      if (found === undefined) {
        if (bare) assertCommand?.(name, argv);
        const spec = !bare && !PACKAGE_NAME.test(name);
        return other(spec ? 'shell.npx.package-spec' : 'shell.npx.acquire', args, ctx);
      }
      // rifty's install links none of them.
      if (!found.bin && found.directories?.bin) {
        if (bare) assertCommand?.(name, argv);
        return other('shell.npx.directories-bin', args, ctx);
      }
      const own = packageBin(name, binsOf(found));
      if (own === undefined) return fail('npm error could not determine executable to run\n', 1);
      bin = own;
      selected = resolveBin(bin, cwd);
    }
    // The program's name, whichever way it was asked for.
    assertCommand?.(bin, argv);
    if (selected.kind !== 'file') return fail(`sh: 1: ${bin}: not found\n`, 127);
    if (!execute) {
      ctx.stderr.write(`${bin}: cannot execute ${selected.path}: no Node executor configured\n`);
      return 126;
    }
    const { path } = selected;
    return started(path, (script) =>
      execute(path, argv, { ...ctx, cwd: script.cwd, env: asSh(script).env }),
    );
  };
}
