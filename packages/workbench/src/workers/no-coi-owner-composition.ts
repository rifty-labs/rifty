/**
 * What the no-COI owner core runs with, handed by its stock or set module (ADR-0622): the builtin
 * groups and net (in `program`'s module) and every optional part. An op whose part is left out
 * refuses by name. Each loader is that module's `import()`, called where the core called it before.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import type { NoCoiOwnerProgram } from './no-coi-program-core.ts';

export interface NoCoiOwnerComposition {
  /** One `import()` of a module listing the builtin groups, the shell installer and net. */
  readonly program: () => Promise<{ readonly install: () => NoCoiOwnerProgram }>;
  /** Fetched beside the program and cached: the first child does not wait for the network. */
  readonly childEntry: () => Promise<unknown>;
  /** `npm-install`: `toolchain.install`, `npm install` in a project command. */
  readonly install?: {
    readonly installer: () => Promise<typeof import('./no-coi-toolchain-install.ts')>;
    readonly claims: () => Promise<typeof import('./no-coi-install-claims.ts')>;
  };
  /** `shell`: `project.run`, `npm run`. */
  readonly projectCommand?: () => Promise<typeof import('./no-coi-project-command.ts')>;
  /**
   * `opfs`: storage, a value ready awaits, so a static import of its module. Without it storage
   * omitted or `preferred` runs in memory (`vfsReason`), `required` rejects with `StorageCapabilityError`.
   */
  readonly opfs?: OpfsStorage;
}

/** Op → feature, what is missing, capability (ADR-0621 §3 message). */
const REFUSALS = {
  install: ['sandbox.toolchain.install', 'npm install', 'npm-install'],
  command: ['sandbox.project.run', 'the shell', 'shell'],
  'start-bin': ['sandbox.toolchain.startBin', 'the network', 'net'],
} as const;

/** The refusal of an op whose part the composition lacks. */
export function refusal(op: keyof typeof REFUSALS): NotImplementedError {
  const [feature, what, capability] = REFUSALS[op];
  return new NotImplementedError(
    feature,
    `${what} is not in this sandbox: add the '${capability}' capability`,
  );
}
