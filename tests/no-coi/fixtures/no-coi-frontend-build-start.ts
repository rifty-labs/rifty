/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5), what its
 * entries share: base + child processes + threads (readline and web streams left out:
 * `readlineAbsent`, `webStreamsAbsent`), zlib or its absence as the entry hands it. Composed from
 * package entries only, as a host on published packages writes it (map item 7): the Worker's
 * dispatch (`startNoCoiWorker`, stock's too), the owner core with the set's own composition
 * (ADR-0622): its program module (`no-coi-frontend-build-program.ts`) and its child module
 * (`no-coi-frontend-build-child.ts`), which the owner caches, so that module's imports count in the
 * owner's rows. OPFS storage left with row 6, the project command with row 5 (an entry may hand it),
 * the npm installer and twin preparation with row 7 (the child module hands twin preparation's
 * absence too). The child module calls the shipped child starter (`installNoCoiChildWorker`) with
 * the set's list, as the stock child does.
 * Entries, each a static composition (I2: no code of an uncomposed capability in its artifacts):
 * `no-coi-frontend-build-worker.ts` (the set), `no-coi-frontend-build-no-zlib-worker.ts` (without
 * zlib: user, 2026-12-19, zlib is the host's choice), `no-coi-frontend-build-command-worker.ts` (with
 * the shell, its git and the project command, still without net: ADR-0622 row 4; the shell's program
 * and child part with it, as the owner checks). Each states its capabilities; the owner checks its
 * parts, the program's and the child's against them (ADR-0622). On the dev server this module is one
 * more request per realm, before the dispatch; bundled, it is inlined: 0 files.
 */
import type { BuiltinGroup } from '@riftydev/io';
import type {
  NoCoiCapability,
  NoCoiOwnerComposition,
} from '@riftydev/workbench/internal/no-coi/owner';
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';

/** The shell, where an entry composes it: the project command and the shell's Node part. */
export interface SetShell {
  readonly projectCommand: NonNullable<NoCoiOwnerComposition['projectCommand']>;
  readonly shell: () => Promise<typeof import('@riftydev/workbench/internal/no-coi/shell')>;
}

/**
 * `zlib`: the entry's `import()` of the zlib group or of io's root for `zlibAbsent`; `capabilities`:
 * what the entry composes beside the set's own (child processes, threads). An entry awaits it: Rollup
 * orders the graphs of an entry with a top-level await differently.
 */
export function startFrontendBuildSet(
  zlib: () => Promise<BuiltinGroup>,
  capabilities: readonly NoCoiCapability[],
  shell?: SetShell,
): Promise<void> {
  // Before the dispatch asks for either stage, so the realm's Resource Timing buffer holds every
  // request it makes: the dev server serves one module per source file, past the default 250 entries.
  performance.setResourceTimingBufferSize(1_000_000);
  // Without the shell, no `import()`: `Promise.all` takes the `undefined` as it is.
  const shellPart = () => shell?.shell().then((module) => module.installProjectShell);
  return startNoCoiWorker({
    child: async () => {
      const [{ startFrontendBuildChild }, group, installShell] = await Promise.all([
        import('./no-coi-frontend-build-child.ts'),
        zlib(),
        shellPart(),
      ]);
      startFrontendBuildChild(group, installShell);
    },
    owner: async () => {
      const { startNoCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
      // The core's static graph has loaded: what the owner requested before this is its start graph
      // (the set spec); its composition's `import()`s all come after.
      performance.mark('rifty-set-owner-static-graph');
      startNoCoiOwner({
        capabilities: ['child-process', 'worker-threads', ...capabilities],
        program: async () => {
          const [module, group, installShell] = await Promise.all([
            import('./no-coi-frontend-build-program.ts'),
            zlib(),
            shellPart(),
          ]);
          return { ...module, list: module.list(group, installShell) };
        },
        childEntry: async () => {
          const [{ composition }, group, installShell] = await Promise.all([
            import('./no-coi-frontend-build-child.ts'),
            zlib(),
            shellPart(),
          ]);
          return { composition: composition(group, installShell) };
        },
        // No `install` (row 7): `toolchain.install` refuses naming 'npm-install'.
        install: undefined,
        // No `projectCommand` unless the entry composes the shell (row 5): `project.run` refuses naming 'shell'.
        projectCommand: shell?.projectCommand,
        // No twin preparation (row 7): its absence, refusing by name where a package needs a twin.
        twins: Object.assign(
          () => import('@riftydev/workbench/internal/no-coi/native-twins-absent'),
          { absent: true } as const,
        ),
        // No `opfs` (row 6): storage runs in memory.
        opfs: undefined,
      });
    },
  });
}
