// The trigger test alone: which package would need a browser twin where it loads (ADR-0622 row 7).
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { TwinSubstitution } from '@riftydev/runtime-js/loader';
import {
  browserTwinHooks,
  matchesBrowserTwin,
  needsBrowserTwin,
  needsThreads,
  threadsRefused,
} from '@riftydev/shadow-registry/runtime/twin-triggers';

/** Refused where it loads: its own report has this as the cause, and the program ends. */
export function refuseThreads(name: string, version: string, subpath: string): void {
  if (needsThreads(name, subpath))
    throw new NotImplementedError(
      'worker_threads.Worker.shared-memory',
      threadsRefused(`${name}@${version}`),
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
    matches: matchesBrowserTwin,
    mainSource: (id, dir) => browserTwinHooks.mainSource(vfs, id, dir),
    redirect(path, owner, bytes): undefined {
      if (!owner || typeof owner.pkg.name !== 'string') return;
      const { name } = owner.pkg;
      const version = (typeof owner.pkg.version === 'string' && owner.pkg.version.trim()) || '';
      const subpath = path.slice(owner.dir === '/' ? 1 : owner.dir.length + 1);
      refuseThreads(name, version, subpath);
      if (
        needsBrowserTwin(name, subpath, bytes) &&
        accepts(name, version, subpath, bytes, vfs, owner.dir)
      )
        missing(name, version || 'unknown');
    },
  });
}
