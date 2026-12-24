import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/installed';
import type { PackageRuntimeBinding as WorkbenchRuntimeBinding } from '@riftydev/shadow-registry/runtime';
import { readInstalledLock } from '@riftydev/shadow-registry/runtime/common';
import { syncMirror } from '@riftydev/vfs/internal';

const optionalFile = (path: string) =>
  syncMirror().existsSync(path) ? syncMirror().readFileBytesSync(path) : null;

/** Saved files remain accessible; invalid lock grants no adapter capability. */
export async function prepareSavedToolchain(cwd: string) {
  let bindings: readonly WorkbenchRuntimeBinding[] = [];
  try {
    const plan = planShadowSubstitutionsFromLockfile(
      JSON.parse(new TextDecoder().decode(readInstalledLock(cwd, optionalFile) ?? undefined)),
    );
    bindings = Object.freeze(
      plan.bindings.map((binding) =>
        Object.freeze({
          adapterId: binding.adapterId,
          packagePath: `${cwd}/${binding.packagePath}`,
        }),
      ),
    );
  } catch {
    // A missing/invalid lock is not installation admission (ADR-0417).
  }
  return bindings;
}
