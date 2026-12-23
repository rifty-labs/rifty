import { builtinShadowSubstitutionCatalog } from '@riftydev/shadow-registry/internal';
import { basename, normalizePath } from '@riftydev/vfs/internal';

/**
 * The command of a substitution's twin asked for by its own name. rifty's lock entry for a twin has no
 * `bin` (npm's always has), and `directories.bin` is what `npm publish` expands into the registry's `bin`.
 */
export function twinBin(name: string, files: Readonly<Record<string, Uint8Array>>): unknown {
  const isTwin = builtinShadowSubstitutionCatalog.recipes.some(
    ({ acquisition }) => acquisition.kind === 'registry' && acquisition.name === name,
  );
  const text = isTwin ? files['package.json'] : undefined;
  if (text === undefined) return undefined;
  const { bin, directories } = JSON.parse(new TextDecoder().decode(text)) as {
    bin?: unknown;
    directories?: { bin?: string };
  };
  if (bin || !directories?.bin) return bin;
  const prefix = `${normalizePath(`/${directories.bin}`).slice(1)}/`;
  const paths = Object.keys(files).filter((path) => path.startsWith(prefix));
  return Object.fromEntries(paths.map((path) => [basename(path), path]));
}
