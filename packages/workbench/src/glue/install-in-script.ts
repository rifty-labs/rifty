/** Installs that a package's install script starts (ADR-0649). Alone: the no-COI owner's start graph has it. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';

/** `env` is that of a package's install script, or of a program it started: only npm's reify sets
 * the package's place in the tree. */
export function inPackageScript({
  npm_package_optional: place,
}: Readonly<Record<string, string>>): boolean {
  return place !== undefined;
}

/** npm would let the two change one tree at a time. */
export function installInItself(root: string): NotImplementedError {
  return new NotImplementedError(
    'npm.install-in-script',
    `an install script of a package installs into the project being installed, ${root}`,
  );
}
