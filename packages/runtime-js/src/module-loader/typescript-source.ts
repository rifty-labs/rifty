/**
 * When a TypeScript module becomes JavaScript, as Node v24.16.0: in `import`'s load and in
 * `Module.prototype._compile` — past `require.extensions`, so a hook registered for the suffix
 * (ts-node, tsx) reads the file as it is (ADR-0680).
 */
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { stripModuleTypes } from '../typescript/strip.ts';
import { type ResolvedModule, isTypeScriptFile } from './resolved-module-read.ts';
import { detectJavaScriptKind } from './resolver-profile.ts';

/** A file's text as the JavaScript that runs, for a reader outside the loader. */
export function javaScriptOf(source: string, path: string): string {
  return isTypeScriptFile(path) ? stripModuleTypes(source, path) : source;
}

/** One loader generation's stripped texts: `import`, format detection and `_compile` strip once. */
export class TypeScriptSources {
  readonly #texts = new Map<string, { readonly source: string; readonly code: string }>();

  /** `named`: the file as Node's error text names it. */
  strip(source: string, id: string, named = id): string {
    const hit = this.#texts.get(id);
    if (hit?.source === source) return hit.code;
    const code = stripModuleTypes(source, named);
    this.#texts.set(id, { source, code });
    return code;
  }

  /** The module as JavaScript of a settled kind; one that is no TypeScript as it is. */
  read(resolved: ResolvedModule, route: 'import' | 'require'): ResolvedModule {
    if (!resolved.typescript) return resolved;
    const { id, kind } = resolved;
    // Node names it by path where the types are stripped to detect the format.
    const named =
      route === 'import' && kind !== 'typescript'
        ? (resolved.url ?? fileURLFromResolvedPath(id).href)
        : id;
    const source = this.strip(resolved.source, id, named).replace(/^#![^\n]*/, '');
    return {
      ...resolved,
      typescript: false,
      written: resolved.source,
      source,
      kind: kind === 'typescript' ? detectJavaScriptKind(undefined, source, true) : kind,
    };
  }

  forget(id?: string): void {
    if (id === undefined) this.#texts.clear();
    else this.#texts.delete(id);
  }
}
