/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5), what its
 * entries share: base + child processes + threads (readline and web streams left out), zlib or its
 * absence as the entry hands it. Composed from package entries only, as a host on published packages
 * writes it (map item 7): the Worker's dispatch (`startNoCoiWorker`, stock's too), the owner core with
 * the set's composition (ADR-0622) and its Node list (`no-coi-frontend-build-child.ts`), the child
 * stage's: child realms start with it, the owner loads it beside the program core, checks it and runs
 * its programs on it, so that module's imports count in the owner's rows. OPFS storage left with row 6,
 * the project command with row 5 (an entry may hand it, and with it the shell), the npm installer and
 * twin preparation with row 7. Entries, each a static composition (I2: no code of an uncomposed
 * capability in its artifacts): `no-coi-frontend-build-worker.ts` (the set),
 * `no-coi-frontend-build-no-zlib-worker.ts` (without zlib: user, 2026-12-19, zlib is the host's
 * choice), `no-coi-frontend-build-command-worker.ts` (with the shell, its git and the project command,
 * still without net: ADR-0622 row 4). Each capability is stated once: an owner part states its own,
 * the list names those only the Node list has a part of. On the dev server this module is one more
 * request per realm, before the dispatch; bundled, it is inlined: 0 files.
 */
import type { BuiltinGroup } from '@riftydev/io';
import type {
  NoCoiListedCapability,
  NoCoiOwnerComposition,
} from '@riftydev/workbench/internal/no-coi/owner';
import { nativeTwinsAbsentOwner } from '@riftydev/workbench/internal/no-coi/native-twins-absent-owner';
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';

/** The shell, where an entry composes it: the project command and the shell's Node part. */
export interface SetShell {
  readonly projectCommand: NonNullable<NoCoiOwnerComposition['projectCommand']>;
  readonly shell: () => Promise<typeof import('@riftydev/workbench/internal/no-coi/shell')>;
}

/**
 * `zlib`: the entry's `import()` of the zlib group or of io's root for `zlibAbsent`; `capabilities`:
 * what the entry composes beside the set's own (child processes, threads) of those only the Node list
 * states. An entry awaits it: Rollup orders the graphs of an entry with a top-level await differently.
 */
export function startFrontendBuildSet(
  zlib: () => Promise<BuiltinGroup>,
  capabilities: readonly NoCoiListedCapability[],
  shell?: SetShell,
): Promise<void> {
  // Before the dispatch asks for either stage, so the realm's Resource Timing buffer holds every
  // request it makes: the dev server serves one module per source file, past the default 250 entries.
  performance.setResourceTimingBufferSize(1_000_000);
  // Without the shell, no `import()`: `Promise.all` takes the `undefined` as it is.
  const shellPart = () => shell?.shell().then((module) => module.noCoiShell);
  return startNoCoiWorker({
    child: async () => {
      const [module, group, installShell] = await Promise.all([
        import('./no-coi-frontend-build-child.ts'),
        zlib(),
        shellPart(),
      ]);
      return { ...module, composition: module.composition(group, installShell) };
    },
    owner: async () => {
      const { noCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
      // The core's static graph has loaded: what the owner requested before this is its start graph
      // (the set spec); its composition's `import()`s all come after.
      performance.mark('rifty-set-owner-static-graph');
      return {
        start: noCoiOwner({
          capabilities: ['child-process', 'worker-threads', ...capabilities],
          // No `install` (row 7): `toolchain.install` refuses naming 'npm-install'.
          install: undefined,
          // No `projectCommand` unless the entry composes the shell (row 5): `project.run` refuses naming 'shell'.
          projectCommand: shell?.projectCommand,
          // No twin preparation (row 7): its absence's owner half, refusing by name where a package needs a twin.
          twins: nativeTwinsAbsentOwner,
          // No `opfs` (row 6): storage runs in memory.
          opfs: undefined,
        }),
      };
    },
  });
}
