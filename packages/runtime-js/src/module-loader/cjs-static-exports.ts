import { parse } from './cjs-lexer/generated/cjs-lexer.js';

export interface CjsStaticExports {
  readonly names: readonly string[];
  readonly reexports: readonly string[];
}

/** The names an ES module can import from a CommonJS text, as Node's own lexer reads them (ADR-0687). */
export function lexCjsStaticExports(source: string): CjsStaticExports {
  try {
    const { exports: names, reexports } = parse(source);
    return { names, reexports };
  } catch {
    // Node's `cjsPreparseModuleExports`: a text the lexer refuses (a hook compiles it) names nothing.
    return { names: [], reexports: [] };
  }
}
