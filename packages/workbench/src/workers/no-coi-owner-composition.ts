/**
 * What the no-COI owner core runs with, handed by its entry (ADR-0622): the entry names every
 * builtin group and every lazily loaded part, the core none. An op whose part is left out refuses
 * by name. Each loader is the entry's `import()`, called where the core asked for it before.
 */
import { NotImplementedError } from '@riftydev/io';
import type { ToolchainRequest } from '@riftydev/runtime-js/internal';
import type { NoCoiOwnerProgram } from './no-coi-owner-program.ts';

export interface NoCoiOwnerComposition {
  /** One `import()` of a module listing the builtin groups and the shell installer. */
  readonly program: () => Promise<{ readonly install: () => NoCoiOwnerProgram }>;
  /** Fetched beside the program and cached: the first child does not wait for the network. */
  readonly childEntry: () => Promise<unknown>;
  readonly savedToolchain: () => Promise<typeof import('./no-coi-saved-toolchain.ts')>;
  readonly snapshotApplication: () => Promise<typeof import('./no-coi-snapshot-application.ts')>;
  /** `npm-install`: `toolchain.install`, `npm install` in a project command. */
  readonly install?: {
    readonly installer: () => Promise<typeof import('./no-coi-toolchain-install.ts')>;
    readonly claims: () => Promise<typeof import('./no-coi-install-claims.ts')>;
    readonly request: () => Promise<typeof import('../glue/npm-shell-command.ts')>;
  };
  /** `shell`: `project.run`, `npm run`. */
  readonly projectCommand?: () => Promise<typeof import('./no-coi-project-command.ts')>;
}

/** Op → the part it needs, and its refusal (ADR-0621 §3 form). */
const REFUSALS = {
  install: {
    part: 'install',
    feature: 'sandbox.toolchain.install',
    what: 'npm install',
    capability: 'npm-install',
  },
  command: {
    part: 'projectCommand',
    feature: 'sandbox.project.run',
    what: 'the shell',
    capability: 'shell',
  },
} as const satisfies Partial<
  Record<
    ToolchainRequest['op'],
    { part: keyof NoCoiOwnerComposition; feature: string; what: string; capability: string }
  >
>;

/** The refusal of an op whose part the composition lacks. */
export function refusal(op: keyof typeof REFUSALS): NotImplementedError {
  const { feature, what, capability } = REFUSALS[op];
  return new NotImplementedError(
    feature,
    `${what} is not in this sandbox: add the '${capability}' capability`,
  );
}

/** The op's refusal when the composition lacks its part; `undefined` when it may run. */
export function compositionRefusal(
  composition: NoCoiOwnerComposition,
  op: ToolchainRequest['op'],
): NotImplementedError | undefined {
  if (!(op in REFUSALS)) return undefined;
  const needed = op as keyof typeof REFUSALS;
  return composition[REFUSALS[needed].part] === undefined ? refusal(needed) : undefined;
}
