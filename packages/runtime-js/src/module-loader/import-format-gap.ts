import { NotImplementedError } from '@riftydev/io';
import { nodeError } from '../internal/node-validators.ts';
import type { ResolvedModule } from './resolver.ts';

const safeReflectApply = Reflect.apply.bind(Reflect);
const stringSlice = String.prototype.slice;
const stringLastIndexOf = String.prototype.lastIndexOf;

const ERR_UNKNOWN_FILE_EXTENSION = nodeError(
  TypeError,
  'ERR_UNKNOWN_FILE_EXTENSION',
  (_: Error, ext: string, path: string) => `Unknown file extension "${ext}" for ${path}`,
);

/**
 * What `import` refuses at load (Node `esm/get_format.js`): a WebAssembly module — Node 24's ESM
 * integration, which rifty's loader has none of, never a parse of its bytes as JavaScript — and an
 * extension Node does not map. `require` of either and resolving its URL are untouched.
 */
export function refuseImportFormat(resolved: ResolvedModule): void {
  if (resolved.kind === 'unknown') {
    const after = (text: string, char: string, skip: number): string =>
      safeReflectApply(stringSlice, text, [
        (safeReflectApply(stringLastIndexOf, text, [char]) as number) + skip,
      ]) as string;
    const base = after(resolved.id, '/', 1);
    throw new ERR_UNKNOWN_FILE_EXTENSION(after(base, '.', 0), resolved.id);
  }
  if (resolved.kind !== 'wasm') return;
  throw new NotImplementedError(
    'module-loader.wasm-import',
    `import of WebAssembly module ${resolved.id}; use WebAssembly.instantiate(fs.readFileSync(path))`,
  );
}
