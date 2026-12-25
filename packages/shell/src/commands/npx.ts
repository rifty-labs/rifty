import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { CommandResolution } from '../command-resolver.ts';
import type { BinExecutor, ShellOptions } from '../shell.ts';
import type { CommandContext, ShellCommand } from '../types.ts';

/** A package's name alone: no version, no path, no URL. */
const PACKAGE_NAME = /^(?:@[^/@:\\]+\/)?[^./@:\\][^/@:\\]*$/u;

interface Manifest {
  readonly name?: unknown;
  readonly bin?: unknown;
  readonly directories?: { readonly bin?: unknown };
}

/** The package of that name in the project npm finds from `cwd`: its nearest package.json or node_modules. */
function installedPackage(fs: FsSync, name: string, cwd: string): Manifest | undefined {
  if (!PACKAGE_NAME.test(name)) return undefined;
  let root = normalizePath(cwd);
  const has = (entry: string) => fs.existsSync(joinPath(root, entry));
  while (root !== '/' && !has('package.json') && !has('node_modules')) root = joinPath(root, '..');
  const file = joinPath(root, 'node_modules', name, 'package.json');
  if (!fs.existsSync(file)) return undefined;
  try {
    const manifest = JSON.parse(new TextDecoder().decode(fs.readFileBytesSync(file)));
    // An alias (`"a": "npm:b"`) is `b` to npm.
    return manifest?.name === name ? manifest : undefined;
  } catch {
    return undefined; // Not a package to npm either.
  }
}

const basename = (path: string): string => normalizePath(`/${path}`).split('/').pop() as string;

/** npm 11's `npm-normalize-package-bin`, then `getBinFromManifest`: one program under any name, else the package's own. */
function packageBin(name: string, bin: unknown): string | undefined {
  const named: readonly (readonly [string, unknown])[] =
    typeof bin === 'string'
      ? [[name, bin]]
      : Array.isArray(bin)
        ? bin.map((file) => [String(file), file])
        : Object.entries(bin ?? {});
  const bins = new Map<string, string>();
  for (const [key, file] of named) {
    const command = basename(key.replace(/\\|:/g, '/'));
    const target = typeof file === 'string' ? normalizePath(`/${file.replace(/\\/g, '/')}`) : '/';
    if (command !== '' && target !== '/') bins.set(command, target);
  }
  if (new Set(bins.values()).size === 1) return bins.keys().next().value;
  const own = basename(name);
  return bins.has(own) ? own : undefined;
}

/** Local npm exec subset; resolution and execution keep their existing owners. */
export function npx(
  resolveBin: (name: string, cwd: string) => CommandResolution,
  fileSystem: () => FsSync,
  execute: BinExecutor | undefined,
  assertCommand: ShellOptions['assertCommand'],
  packages?: ShellCommand,
): ShellCommand {
  /** What this project has no program for: npm's own npx where the host has it. */
  const other = (feature: string, args: string[], ctx: CommandContext) => {
    if (packages === undefined) throw new NotImplementedError(feature);
    return packages(args, ctx);
  };
  return async (args, ctx) => {
    let index = 0;
    while (args[index] === '--no-install') index++;
    if (args[index] === '--') index++;
    else if (args[index]?.startsWith('-')) return other('shell.npx.options', args, ctx);
    const name = args[index++];
    if (!name) return other('shell.npx.interactive', args, ctx);
    const argv = args.slice(index);
    const bare = !/[@/\\:]/u.test(name);
    let bin = name;
    let selected: CommandResolution = bare
      ? resolveBin(name, ctx.cwd)
      : { kind: 'miss', reason: 'bare' };
    if (selected.kind !== 'file') {
      const found = installedPackage(fileSystem(), name, ctx.cwd);
      if (found === undefined) {
        if (bare) assertCommand?.(name, argv);
        const spec = !bare && !PACKAGE_NAME.test(name);
        return other(spec ? 'shell.npx.package-spec' : 'shell.npx.acquire', args, ctx);
      }
      // rifty's install links none of them.
      if (!found.bin && found.directories?.bin)
        return other('shell.npx.directories-bin', args, ctx);
      const own = packageBin(name, found.bin);
      if (own === undefined) {
        ctx.stderr.write('npm error could not determine executable to run\n');
        return 1;
      }
      bin = own;
      selected = resolveBin(bin, ctx.cwd);
    }
    // The program's name, whichever way it was asked for.
    assertCommand?.(bin, argv);
    if (selected.kind !== 'file') {
      ctx.stderr.write(`sh: 1: ${bin}: not found\n`);
      return 127;
    }
    if (!execute) {
      ctx.stderr.write(`${bin}: cannot execute ${selected.path}: no Node executor configured\n`);
      return 126;
    }
    return execute(selected.path, argv, ctx);
  };
}
