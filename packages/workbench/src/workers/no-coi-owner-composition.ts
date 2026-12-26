/**
 * What the no-COI owner core runs with, handed by its stock or set module (ADR-0622): the builtin
 * groups and net (in `program`'s module) and every optional part. An op whose part is left out
 * refuses by name. Each loader is that module's `import()`, called where the core called it before.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { SyncRpcHandler } from '@riftydev/kernel';
import type { TwinSubstitution } from '@riftydev/runtime-js/loader';
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import type { NoCoiOwnerProgram } from './no-coi-program-core.ts';
import type { createTwinPreparation } from './no-coi-twin-preparation.ts';

/** What the core runs a launch and a child's `twin.prepare` with: twin preparation or its absence. */
export interface NoCoiTwins {
  launch(cwd: string, entry?: string): Promise<TwinSubstitution>;
  cancel(): Promise<void>;
  readonly child: SyncRpcHandler;
}

export interface NoCoiOwnerComposition {
  /** One `import()` of a module listing the builtin groups, the shell installer and net. */
  readonly program: () => Promise<{ readonly install: () => NoCoiOwnerProgram }>;
  /** Fetched beside the program and cached: the first child does not wait for the network. */
  readonly childEntry: () => Promise<unknown>;
  /** `npm-install`: `toolchain.install`, `npm install` in a project command. */
  readonly install?: {
    readonly installer: () => Promise<typeof import('./no-coi-toolchain-install.ts')>;
    readonly claims: () => Promise<typeof import('./no-coi-install-claims.ts')>;
    /** The warning of an install whose script changed `package.json`: installed, not kept. */
    readonly report: () => Promise<
      Pick<typeof import('../glue/npm-shell-command.ts'), 'installNotKeptReason'>
    >;
  };
  /** `shell`: `project.run`, `npm run`. */
  readonly projectCommand?: () => Promise<typeof import('./no-coi-project-command.ts')>;
  /**
   * `native-twins`: twin preparation (`no-coi-twin-preparation.ts`), a native package's browser twin
   * at each Node launch and on a child's `twin.prepare`; or its absence (the set's
   * `no-coi-twins-absent.ts`), which refuses by name where a package would need one. Required: only
   * the trigger test names the need, and the core, in every start graph, holds neither.
   */
  readonly twins: () => Promise<{
    readonly createTwinPreparation: (
      ...args: Parameters<typeof createTwinPreparation>
    ) => NoCoiTwins;
  }>;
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
