// The trigger test alone: which package would need a browser twin where it loads (ADR-0622 row 7).
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { TwinSubstitution } from '@riftydev/runtime-js/loader';
import {
  matchesThreaded,
  needsThreads,
  threadsRefused,
} from '@riftydev/shadow-registry/runtime/threaded-bindings';
import {
  browserTwinHooks,
  matchesBrowserTwin,
  needsBrowserTwin,
} from '@riftydev/shadow-registry/runtime/twin-triggers';

/** A page without isolation looks at what works in threads too. */
export const matchesWithoutThreads = (path: string, name: string | undefined) =>
  matchesBrowserTwin(path, name) || matchesThreaded(path, name);

/**
 * Runs in place of a file that works in threads: the program ends as by an uncaught error. Thrown,
 * the refusal would be lost: rolldown 1.0.3 catches what its binding throws and reports another.
 */
export const threadsSource: NonNullable<ReturnType<TwinSubstitution>['sourceFor']> = (
  path,
  owner,
  text,
) => {
  const { name = '', version = '' } = owner.pkg;
  if (!needsThreads(name, path.slice(owner.dir.length + 1))) return undefined;
  const refusal = new NotImplementedError(
    'worker_threads.Worker.shared-memory',
    threadsRefused(`${name}@${version}`),
  );
  // The file's own text stays behind, never reached: `import { parse }` finds its names there.
  return `require('node:fs').writeSync(2, ${JSON.stringify(`${refusal}\n`)});
process.exit(1);
throw new Error(${JSON.stringify(refusal.message)});
${text}`;
};

/** No twin is prepared for it here: its build is threads over one memory. */
export function refuseThreadedTwin(name: string, version: string): void {
  if (name === 'pnpm')
    throw new NotImplementedError(
      `pnpm@${version}`,
      threadsRefused('pnpm 12 is a native program; its WebAssembly build'),
    );
}

/**
 * A launch's hook without a twin to hand: `missing` names a package that needs one where it loads,
 * with neither the catalogue hook nor semver. Used where nothing is prepared (no hint) and by the
 * absence of twin preparation.
 */
export function detectTwins(missing: (name: string, version: string) => never): TwinSubstitution {
  const { accepts } = browserTwinHooks;
  return (vfs) => ({
    matches: matchesWithoutThreads,
    sourceFor: threadsSource,
    mainSource: (id, dir) => browserTwinHooks.mainSource(vfs, id, dir),
    redirect(path, owner, bytes): undefined {
      if (!owner || typeof owner.pkg.name !== 'string') return;
      const { name } = owner.pkg;
      const version = (typeof owner.pkg.version === 'string' && owner.pkg.version.trim()) || '';
      const subpath = path.slice(owner.dir === '/' ? 1 : owner.dir.length + 1);
      if (
        needsBrowserTwin(name, subpath, bytes) &&
        accepts(name, version, subpath, bytes, vfs, owner.dir)
      ) {
        refuseThreadedTwin(name, version);
        missing(name, version || 'unknown');
      }
    },
  });
}
