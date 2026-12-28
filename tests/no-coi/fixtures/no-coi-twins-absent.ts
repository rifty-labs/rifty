/**
 * Twin preparation's absence (capability `native-twins`, ADR-0622 row 7): what a composition without
 * it hands in its place, each the `import()` the part's module would be at that point: the owner's
 * `twins` (every launch, a child's `twin.prepare`) and the child's launch hook. A package that would
 * need a browser twin, by the test that names one without a prepared twin, throws by name where it
 * loads; nothing is looked up, fetched or delivered. A set's piece, as the set's program and child
 * modules: no package home until the public composition entry (map item 7).
 */
import { NotImplementedError } from '../../../packages/io/src/primitives.ts';
import type { NoCoiTwins } from '../../../packages/workbench/src/workers/no-coi-owner-composition.ts';
import { detectTwins } from '../../../packages/workbench/src/workers/no-coi-twin-detection.ts';

function refuse(name: string, version: string): never {
  throw new NotImplementedError(
    `twin-catalogue.${name}@${version}`,
    "twin preparation is not in this sandbox: add the 'native-twins' capability",
  );
}

/** A launch's hook, owner or child. */
export const twinsAbsent = detectTwins(refuse);

/** The owner's: every launch gets the hook; a child's `twin.prepare` is refused alike. */
export function createTwinPreparation(): NoCoiTwins {
  return {
    launch: async () => twinsAbsent,
    cancel: async () => {},
    async child(request) {
      const { name, version } = (request ?? {}) as Record<string, unknown>;
      if (typeof name !== 'string' || typeof version !== 'string')
        throw Error('invalid twin preparation request');
      return refuse(name, version);
    },
  };
}
