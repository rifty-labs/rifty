/**
 * The loader's analyses of a file computed ahead of any run (ADR-0572 Corrections 2026-12-21): the
 * isolate host's template build runs it once per template `.js` / `.cjs`; the guest's loader takes
 * a result only for the very bytes it was computed from (`ModuleLoaderOptions.precomputedAnalysis`).
 */
import { analyzeCjsSource } from './cjs.ts';
import { type ModuleAnalysis, moduleTexts } from './resolved-module-read.ts';
import { detectSyntax } from './resolver-profile.ts';

export type { ModuleAnalysis } from './resolved-module-read.ts';

/**
 * What reading `bytes` and compiling them as CommonJS (not in a child realm) compute: the syntax
 * detection of a `.js`, the CommonJS analysis unless it throws (the loader then throws its own
 * error, naming the file). Undefined: neither.
 */
export function analyzeModule(path: string, bytes: Uint8Array): ModuleAnalysis | undefined {
  const js = path.endsWith('.js');
  if (!js && !path.endsWith('.cjs')) return undefined;
  const { compiled, cjs } = moduleTexts(bytes);
  const syntax = js ? detectSyntax(compiled) : undefined;
  let analysis: ModuleAnalysis['cjs'];
  try {
    analysis = analyzeCjsSource(cjs, path, false);
  } catch {
    analysis = undefined;
  }
  if (analysis === undefined) return syntax === undefined ? undefined : { syntax };
  return syntax === undefined ? { cjs: analysis } : { syntax, cjs: analysis };
}
