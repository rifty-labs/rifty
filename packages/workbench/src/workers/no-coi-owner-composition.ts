/**
 * What the no-COI owner core runs with, handed by its stock or set module (ADR-0622): the capabilities
 * only the Node list has a part of, and the owner's own parts, each stating its capability. The Node
 * list is the dispatch's child stage: one list for both Node realms. An op whose part is left out
 * refuses by name. Each loader is that module's `import()`, called where the core called it before.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { SyncRpcHandler } from '@riftydev/kernel';
import type { NoCoiCapability, NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import type { TwinSubstitution } from '@riftydev/runtime-js/loader';
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import type { NoCoiNet } from './no-coi-net.ts';
import type { createTwinPreparation } from './no-coi-twin-preparation.ts';

export type { NoCoiCapability };

/** What the core runs a launch and a child's `twin.prepare` with: twin preparation or its absence. */
export interface NoCoiTwins {
  launch(cwd: string, entry?: string): Promise<TwinSubstitution>;
  cancel(): Promise<void>;
  readonly child: SyncRpcHandler;
}

/** The owner's half of `native-twins` (`NoCoiTwinsPart.owner` loads it): preparation or its absence. */
export interface NoCoiTwinsModule {
  readonly createTwinPreparation: (...args: Parameters<typeof createTwinPreparation>) => NoCoiTwins;
}

/** The Node list (`NoCoiChildComposition`), its owner halves typed. */
export type NoCoiNodeComposition = NoCoiChildComposition<NoCoiNet, () => Promise<NoCoiTwinsModule>>;

/** Stated by an owner part: `npm-install` by `install`, `shell` (and its `git`) by `projectCommand`, `opfs` by `opfs`. */
type OwnerStated = 'npm-install' | 'shell' | 'git' | 'native-twins' | 'opfs';
export type NoCoiListedCapability = Exclude<NoCoiCapability, OwnerStated>;

/**
 * Each part is stated, `undefined` its absence, so a part left out is a compile error. The Node list is
 * no field: the dispatch hands the owner the Worker entry's child stage, which child realms start.
 */
export interface NoCoiOwnerComposition {
  /** The capabilities whose only parts are in the Node list: ready carries them before it lands. */
  readonly capabilities: readonly NoCoiListedCapability[];
  /**
   * `native-twins`, the owner's half: twin preparation's `import()`, or its absence as shipped
   * (`nativeTwinsAbsent.owner`, `absent` on it). The child's half is the Node list's `twins`.
   */
  readonly twins: (() => Promise<NoCoiTwinsModule>) & { readonly absent?: true };
  /** The program core's `import()` (`./internal/no-coi/program`): states no capability. */
  readonly program: () => Promise<typeof import('./no-coi-program-core.ts')>;
  /** `npm-install`: `toolchain.install`, `npm install` in a project command. */
  readonly install:
    | {
        readonly installer: () => Promise<typeof import('./no-coi-toolchain-install.ts')>;
        readonly claims: () => Promise<typeof import('./no-coi-install-claims.ts')>;
      }
    | undefined;
  /** `shell` (and `git`, its command in this build): `project.run`, `npm run`. */
  readonly projectCommand:
    | (() => Promise<typeof import('./no-coi-project-command.ts')>)
    | undefined;
  /**
   * `opfs`: storage, a value ready awaits, so a static import of its module. Without it storage
   * omitted or `preferred` runs in memory (`vfsReason`), `required` rejects with `StorageCapabilityError`.
   */
  readonly opfs: OpfsStorage | undefined;
}

const OWNER_STATED: Readonly<Record<OwnerStated, string>> = {
  'npm-install': 'install',
  shell: 'projectCommand',
  git: 'projectCommand',
  'native-twins': 'twins',
  opfs: 'opfs',
};

/** Every capability the composition has: the listed ones and those its owner parts state. */
export function composedCapabilities(composition: NoCoiOwnerComposition): NoCoiCapability[] {
  const { install, projectCommand, opfs } = composition;
  return [
    ...composition.capabilities,
    ...(install ? (['npm-install'] as const) : []),
    ...(projectCommand ? (['shell', 'git'] as const) : []),
    ...(composition.twins && !composition.twins.absent ? (['native-twins'] as const) : []),
    ...(opfs ? (['opfs'] as const) : []),
  ];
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
 * fetch's bodies on its web streams. `git` is `projectCommand`'s too, until the shell composes
 * without git (goal Decisions, 2026-12-26).
 */
const REQUIRES = [
  ['net', 'needs', 'fetch'],
  ['fetch', 'needs', 'web-streams'],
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

/** Before anything starts: an id an owner part states written in the list, and what the list requires. */
export function compositionError(composition: NoCoiOwnerComposition): TypeError | undefined {
  for (const capability of composition.capabilities as readonly string[])
    if (Object.hasOwn(OWNER_STATED, capability))
      return new TypeError(
        `capability '${capability}' is stated by the owner's '${OWNER_STATED[capability as OwnerStated]}': leave it out of the list`,
      );
  const listed = new Set<string>(composedCapabilities(composition));
  for (const [capability, phrase, needed] of REQUIRES)
    if (listed.has(capability) && !listed.has(needed))
      return new TypeError(
        `capability '${capability}' ${phrase} '${needed}': add it to the composition`,
      );
}
