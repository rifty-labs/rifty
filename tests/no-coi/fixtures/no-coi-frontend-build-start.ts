/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5), what its
 * entries share: base + child processes + threads (readline and web streams left out:
 * `readlineAbsent`, `webStreamsAbsent`), zlib or its absence as the entry hands it. Its owner is the
 * core (`no-coi-owner-core.ts`) with the set's own composition (ADR-0622): its program module
 * (`no-coi-frontend-build-program.ts`) and its child module (`no-coi-frontend-build-child.ts`), which
 * the owner caches, so that module's imports count in the owner's rows. OPFS storage left with row 6,
 * the project command with row 5 (an entry may hand it), the npm installer and twin preparation with
 * row 7 (the child module hands twin preparation's absence too). The child module calls the
 * shipped child starter (`installNoCoiChildWorker`) with the set's list, as the stock child does.
 * Entries, each a static composition (I2: no code of an uncomposed capability in its artifacts):
 * `no-coi-frontend-build-worker.ts` (the set), `no-coi-frontend-build-no-zlib-worker.ts` (without
 * zlib: user, 2026-12-19, zlib is the host's choice), `no-coi-frontend-build-command-worker.ts` (with
 * the project command and the shell it runs, still without net: ADR-0622 row 4). On the dev server
 * this module is one more request per realm, before the core; bundled, it is inlined: 0 files.
 */
import type { BuiltinGroup } from '../../../packages/io/src/index.ts';
import type { NoCoiOwnerComposition } from '../../../packages/workbench/src/workers/no-coi-owner-composition.ts';

declare const self: DedicatedWorkerGlobalScope;

/** `zlib`: the entry's `import()` of the zlib group or of io's root for `zlibAbsent`. */
export async function startFrontendBuildSet(
  zlib: () => Promise<BuiltinGroup>,
  parts: Pick<NoCoiOwnerComposition, 'projectCommand'> = {},
): Promise<void> {
  // Before any other import, so the realm's Resource Timing buffer holds every request it makes: the
  // dev server serves one module per source file, past the default 250 entries.
  performance.setResourceTimingBufferSize(1_000_000);
  if (self.name === 'rifty-no-coi-node-child/v1') {
    const [{ startFrontendBuildChild }, group] = await Promise.all([
      import('./no-coi-frontend-build-child.ts'),
      zlib(),
    ]);
    startFrontendBuildChild(group);
    return;
  }
  // As the stock entry: the runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  const { startNoCoiOwner } = await import(
    '../../../packages/workbench/src/workers/no-coi-owner-core.ts'
  );
  // The core's static graph has loaded: what the owner requested before this is its start graph (the
  // set spec); its composition's `import()`s all come after.
  performance.mark('rifty-set-owner-static-graph');
  startNoCoiOwner({
    program: async () => {
      const [{ install }, group] = await Promise.all([
        import('./no-coi-frontend-build-program.ts'),
        zlib(),
      ]);
      return { install: () => install(group) };
    },
    childEntry: () => Promise.all([import('./no-coi-frontend-build-child.ts'), zlib()]),
    // No `install` (row 7): `toolchain.install` refuses naming 'npm-install'.
    // No twin preparation (row 7): its absence, refusing by name where a package needs a twin.
    twins: () => import('./no-coi-twins-absent.ts'),
    // No `projectCommand` unless the entry hands it (row 5): `project.run` refuses naming 'shell'.
    // No `opfs` (row 6): storage runs in memory.
    ...parts,
  });
}
