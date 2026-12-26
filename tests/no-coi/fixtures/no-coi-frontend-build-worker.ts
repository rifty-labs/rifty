/// <reference lib="webworker" />
/**
 * The frontend-build set's no-COI toolchain (epic no-coi-composable-sandbox, map item 5): base +
 * child processes + zlib + threads (readline and web streams left out: `readlineAbsent`,
 * `webStreamsAbsent`). Its owner is the core (`no-coi-owner-core.ts`) with the set's own composition
 * (ADR-0622): its program module (`no-coi-frontend-build-program.ts`) and its child module
 * (`no-coi-frontend-build-child.ts`), which the owner caches, so that module's imports count in
 * the owner's rows. Later PRs of the item 5 cut change here:
 * - npm installer leaves this composition in its PR, with its lines in the program and child modules
 *   (a cut in the owner program alone keeps the row red: measured with vm and WASI (row 3), net
 *   (row 4) and shell (row 5)); OPFS storage left with row 6, the project command with row 5;
 * - item 6: the child module becomes the shipped child entry composed with the same set.
 * `?zlib=none`: the same set without zlib (user, 2026-12-19: zlib is the host's choice), owner and
 * child list `zlibAbsent`; the other's group is never fetched.
 * `?command`: the same set with the project command (and the shell it runs), still without net:
 * for a command's runs on a composition without net (ADR-0622 row 4).
 */
export {};
declare const self: DedicatedWorkerGlobalScope;

// Before any import, so the realm's Resource Timing buffer holds every request it makes: the dev
// server serves one module per source file, past the default 250 entries.
performance.setResourceTimingBufferSize(1_000_000);
// Fetched beside the module that lists it: no request waits for another. io's root, as the program and
// child modules import it: the absences come with what runs a program, never in the start graph.
const zlib =
  new URL(self.location.href).searchParams.get('zlib') === 'none'
    ? async () => (await import('../../../packages/io/src/index.ts')).zlibAbsent
    : async () =>
        (await import('../../../packages/runtime-js/src/builtins/groups/zlib.ts')).zlibBuiltins;
if (self.name === 'rifty-no-coi-node-child/v1') {
  const [{ startFrontendBuildChild }, group] = await Promise.all([
    import('./no-coi-frontend-build-child.ts'),
    zlib(),
  ]);
  startFrontendBuildChild(group);
} else {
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
    // row 7
    install: {
      installer: () =>
        import('../../../packages/workbench/src/workers/no-coi-toolchain-install.ts'),
      claims: () => import('../../../packages/workbench/src/workers/no-coi-install-claims.ts'),
    },
    // No `projectCommand` (row 5): `project.run` refuses naming 'shell'; `?command` composes it.
    // No `opfs` (row 6): storage runs in memory.
    ...(new URL(self.location.href).searchParams.has('command')
      ? {
          projectCommand: () =>
            import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
        }
      : {}),
  });
}
