/**
 * What the no-COI owner core runs with, handed by its stock or set module (ADR-0622): the
 * capabilities it composes, the builtin groups and net (in `program`'s module) and every optional
 * part. An op whose part is left out refuses by name. Each loader is that module's `import()`,
 * called where the core called it before.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { SyncRpcHandler } from '@riftydev/kernel';
import type { NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import type { TwinSubstitution } from '@riftydev/runtime-js/loader';
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import type { check, install } from './no-coi-program-core.ts';
import type { NoCoiOwnerProgramList } from './no-coi-program-core.ts';
import type { createTwinPreparation } from './no-coi-twin-preparation.ts';

/** Every capability a no-COI composition names (user, 2026-12-28); stock lists them all. */
export type NoCoiCapability =
  | 'child-process'
  | 'worker-threads'
  | 'readline'
  | 'web-streams'
  | 'vm'
  | 'wasi'
  | 'zlib'
  | 'net'
  | 'fetch'
  | 'shell'
  | 'git'
  | 'npm-install'
  | 'native-twins'
  | 'opfs';

/** What the core runs a launch and a child's `twin.prepare` with: twin preparation or its absence. */
export interface NoCoiTwins {
  launch(cwd: string, entry?: string): Promise<TwinSubstitution>;
  cancel(): Promise<void>;
  readonly child: SyncRpcHandler;
}

/**
 * A program module: its list, and the program core's `install` and `check` it re-exports, so the
 * core reaches them through the one `import()` it awaits (ADR-0620).
 */
export interface NoCoiProgramModule {
  readonly list: NoCoiOwnerProgramList;
  readonly install: typeof install;
  readonly check: typeof check;
}

/**
 * Each part is stated, `undefined` its absence where it has no absence of its own, so a part left out
 * is a compile error; a JS host's is checked against `capabilities` before ready.
 */
export interface NoCoiOwnerComposition {
  /** Stated once: the owner's parts are checked against it before ready, the program's and the child's when they land. */
  readonly capabilities: readonly NoCoiCapability[];
  /** One `import()` of a module listing the builtin groups, the shell installer and net. */
  readonly program: () => Promise<NoCoiProgramModule>;
  /**
   * Fetched beside the program and cached: the first child does not wait for the network. The module
   * whose composition the owner checks: the Worker entry must start its child realm with the same one,
   * which the owner cannot see. One that fails to load is not checked: the child that needs it reports it.
   */
  readonly childEntry: () => Promise<{ readonly composition: NoCoiChildComposition }>;
  /** `npm-install`: `toolchain.install`, `npm install` in a project command. */
  readonly install:
    | {
        readonly installer: () => Promise<typeof import('./no-coi-toolchain-install.ts')>;
        readonly claims: () => Promise<typeof import('./no-coi-install-claims.ts')>;
      }
    | undefined;
  /** `shell`: `project.run`, `npm run`. */
  readonly projectCommand:
    | (() => Promise<typeof import('./no-coi-project-command.ts')>)
    | undefined;
  /**
   * `native-twins`: twin preparation (`no-coi-twin-preparation.ts`), a native package's browser twin
   * at each Node launch and on a child's `twin.prepare`; or its absence
   * (`no-coi-twin-preparation-absent.ts`, `absent: true`), which refuses by name where a package would need one.
   * Required: only the trigger test names the need, and the core, in every start graph, holds neither.
   */
  readonly twins: (() => Promise<{
    readonly createTwinPreparation: (
      ...args: Parameters<typeof createTwinPreparation>
    ) => NoCoiTwins;
  }>) & { readonly absent?: true };
  /**
   * `opfs`: storage, a value ready awaits, so a static import of its module. Without it storage
   * omitted or `preferred` runs in memory (`vfsReason`), `required` rejects with `StorageCapabilityError`.
   */
  readonly opfs: OpfsStorage | undefined;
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

/** A failed fetch is the program's error. Chromium keeps a failed import() for the Worker's life. */
export function programLoadError(cause: unknown): Error {
  const error = new Error(
    `What runs a Node program did not load (${cause instanceof Error ? cause.message : String(cause)}). This Worker cannot fetch it again: sandbox.restart() opens one that does.`,
    { cause },
  );
  error.name = 'SandboxProgramLoadError';
  return error;
}

/**
 * Capability → what it cannot run without: net's http is built on Node's fetch classes, Node's
 * fetch's bodies on its web streams, git is a shell command. `shell` → `git` only until the shell
 * composes without git (goal Decisions, 2026-12-26: a shell without git answers `git` by name).
 */
const REQUIRES = [
  ['net', 'needs', 'fetch'],
  ['fetch', 'needs', 'web-streams'],
  ['git', 'needs', 'shell'],
  ['shell', 'in this build includes', 'git'],
] as const;

/** What a realm lists for a capability: 0 neither, 1 its absence, 2 its part, 3 both. */
export type Lists = 0 | 1 | 2 | 3;
const LISTS = [
  'neither its part nor its absence',
  'its absence',
  'its part',
  'its part and its absence',
];

/** A realm's parts that disagree with the composition's list. */
export function mismatch(
  capability: string,
  listed: boolean,
  realm: string,
  lists: Lists,
): TypeError {
  const add =
    lists === 3
      ? ''
      : `: add ${listed ? 'its part' : lists ? 'it to the composition' : 'its absence'}`;
  return new TypeError(
    `capability '${capability}' is ${listed ? '' : 'not '}in the composition, but ${realm} lists ${LISTS[lists]}${add}`,
  );
}

/** Before anything starts: what the list requires, and the owner's own parts against it. */
export function compositionError(composition: NoCoiOwnerComposition): TypeError | undefined {
  const listed = new Set<string>(composition.capabilities);
  for (const [capability, phrase, needed] of REQUIRES)
    if (listed.has(capability) && !listed.has(needed))
      return new TypeError(
        `capability '${capability}' ${phrase} '${needed}': add it to the composition`,
      );
  const twins = composition.twins;
  const parts: [string, Lists][] = [
    ['npm-install', composition.install ? 2 : 1],
    ['shell', composition.projectCommand ? 2 : 1],
    ['native-twins', twins ? (twins.absent ? 1 : 2) : 0],
    ['opfs', composition.opfs ? 2 : 1],
  ];
  for (const [capability, lists] of parts)
    if (lists !== (listed.has(capability) ? 2 : 1))
      return mismatch(capability, listed.has(capability), 'the owner', lists);
}
