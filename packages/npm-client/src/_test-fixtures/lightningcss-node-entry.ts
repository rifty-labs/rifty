/** What `lightningcss-wasm` has for Node; rifty refuses a twin without it. */
export function nodeEntryOf(name: string): {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, string>>;
} {
  if (name !== 'lightningcss-wasm') return { fields: {}, files: {} };
  const node = { import: './wasm-node.mjs', require: './wasm-node.cjs' };
  return {
    fields: { exports: { '.': { node } } },
    files: { 'wasm-node.mjs': '', 'wasm-node.cjs': '' },
  };
}
