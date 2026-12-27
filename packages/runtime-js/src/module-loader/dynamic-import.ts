import { importSettled, importStarted } from '../internal/pending-imports.ts';
import type { EsmLoaderDeps } from './esm-job-types.ts';
import { dynamicImportAttributes } from './import-attributes.ts';
import type { ResolvedModule } from './resolver.ts';

/** `import()` of the code in `filename`; `importer` where that is an ES module. */
export function createDynamicImport(
  filename: string,
  deps: Pick<EsmLoaderDeps, 'resolve' | 'loadAsyncResolved'>,
  importer?: ResolvedModule,
) {
  // ADR-0594: pending until it settles (it holds the loop only where rifty keeps main's outcome).
  return async (specifier: unknown, options?: unknown): Promise<Record<string, unknown>> => {
    importStarted();
    try {
      // V8 reads both before it asks the loader: these errors do not wait. A Symbol throws.
      const name = `${specifier as string}`;
      const attributes = dynamicImportAttributes(options);
      try {
        const found = deps.resolve(name, filename, true, importer, attributes);
        return (await deps.loadAsyncResolved(found)).namespace;
      } finally {
        // Node 24.16.0: the caller hears three turns after the module has settled.
        for (let turn = 0; turn < 3; turn += 1) await undefined;
      }
    } finally {
      importSettled();
    }
  };
}
