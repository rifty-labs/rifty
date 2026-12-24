import { createRequire } from 'node:module';

/** runtime-js's own: this folder is no package. */
export type Options = Record<string, unknown> & { readonly ecmaVersion: 'latest' };
export const { parse, tokenizer } = createRequire(
  new URL('../../../packages/runtime-js/package.json', import.meta.url),
)('acorn') as {
  parse(source: string, options: Options): unknown;
  tokenizer(source: string, options: Options): Iterable<{ start: number; end: number }>;
};
