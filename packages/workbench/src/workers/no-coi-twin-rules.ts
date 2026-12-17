// Load at Node launch only. Boot, eval and filesystem operations must not fetch shadow-registry.
import { NotImplementedError } from '@riftydev/io';
import { loadTwinSubstitution } from '@riftydev/runtime-js/internal';
import type { TwinSubstitution, TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import { matchesBrowserTwin, needsBrowserTwin } from '@riftydev/shadow-registry/runtime';

export interface PreparedTwins {
  catalogue: TwinSubstitutionOptions['catalogue'];
  results: { name: string; version: string; root?: string; error?: string; retry?: () => void }[];
}

function unseen(name: string, version: string): never {
  throw new NotImplementedError(
    `twin-catalogue.${name}@${version}.missing-twin`,
    'Run npm install or start the program from the project directory.',
  );
}

// Only this launch's roots are visible to resolution, even after a warm launch in another project.
export function twinOptions(
  source: PreparedTwins | ((name: string, version: string) => PreparedTwins),
): TwinSubstitutionOptions {
  const { catalogue, results } =
    typeof source === 'function' ? { catalogue: [], results: [] } : source;
  return {
    catalogue,
    matches: matchesBrowserTwin,
    onMissingRule(name, version, subpath, bytes) {
      if (!needsBrowserTwin(name, subpath, bytes)) return;
      if (typeof source === 'function') {
        const ready = source(name, version);
        if (ready.catalogue.length) return twinOptions(ready);
      }
      unseen(name, version);
    },
    ensureTwin(name, version) {
      const trigger = catalogue.find((rule) => rule.twin.packageName === name)?.packageName ?? name;
      const result = results.find((item) => item.name === name && item.version === version);
      if (!result) unseen(trigger, version);
      if (result.error) {
        result.retry?.();
        throw new NotImplementedError(
          `twin-catalogue.${trigger}@${version}.delivery`,
          `${name}@${version}: ${result.error}. Run the command again to retry.`,
        );
      }
      return result.root;
    },
  };
}

// Without a hint there can be no redirects or cached roots. Still name an actual
// missed binding, without loading the catalogue hook and semver for a plain bin.
export async function invocationTwins(
  source: Parameters<typeof twinOptions>[0],
): Promise<TwinSubstitution> {
  if (typeof source !== 'function' && !source.catalogue.length) {
    return () => ({
      matches: matchesBrowserTwin,
      redirect(path, owner, bytes): undefined {
        if (!owner || typeof owner.pkg.name !== 'string') return;
        const { name, version } = owner.pkg;
        const subpath = path.slice(owner.dir === '/' ? 1 : owner.dir.length + 1);
        if (needsBrowserTwin(name, subpath, bytes))
          unseen(name, (typeof version === 'string' && version.trim()) || 'unknown');
      },
    });
  }
  const { createTwinSubstitutionHook } = await loadTwinSubstitution();
  const options = twinOptions(source);
  return (vfs) => createTwinSubstitutionHook(vfs, options);
}
