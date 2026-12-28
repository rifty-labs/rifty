/**
 * Twin preparation's absence, the child's hook (capability `native-twins`, ADR-0622 row 7): what a
 * composition without it hands as a child's `prepareTwins`, the `import()` the part's module would be
 * at each launch; the owner's absence (`no-coi-twin-preparation-absent.ts`) hands it at each of its
 * own. A package that would need a browser twin, by the test that names one without a prepared twin,
 * throws by name where it loads; nothing is looked up, fetched or delivered.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { detectTwins } from './no-coi-twin-detection.ts';

export function refuseTwin(name: string, version: string): never {
  throw new NotImplementedError(
    `twin-catalogue.${name}@${version}`,
    "twin preparation is not in this sandbox: add the 'native-twins' capability",
  );
}

/** A launch's hook, owner or child. */
export const twinsAbsent = detectTwins(refuseTwin);
