import type { CjsExtensionHook } from './cjs.ts';

// Captured at load: a guest's later `JSON.parse` is not Node's either.
const jsonParse = JSON.parse;

/** The value of a JSON module's text; `file` stands before the parser's words, as in Node. */
export function parseJsonModule(text: string, file: string): unknown {
  try {
    return jsonParse(text);
  } catch (error) {
    (error as Error).message = `${file}: ${(error as Error).message}`;
    throw error;
  }
}

/** Node's `import` parses JSON itself: no `require.extensions`. */
export function importedJsonDeps<T extends { readonly defaultJsonExtension: CjsExtensionHook }>(
  deps: T,
) {
  const extensions: Record<string, CjsExtensionHook> = Object.create(null);
  extensions['.json'] = deps.defaultJsonExtension;
  return { ...deps, extensions };
}
