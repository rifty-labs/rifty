/**
 * The loader's analyses of a file computed ahead of any run (ADR-0572 Corrections 2026-12-21): the
 * isolate host's template build runs it once per template `.js` / `.cjs`; the guest's loader takes
 * a result only for the very bytes it was computed from (`ModuleLoaderOptions.precomputedAnalysis`).
 */
import { assertCjsFunctionBody } from './cjs-factory.ts';
import { analyzedCjsSource } from './cjs-source-rewrite.ts';
import { analyzeCjsSource } from './cjs.ts';
import { esmRoutingOnParsed, planEsm } from './esm-ast.ts';
import { encodeEsmPlanRecord } from './esm-plan-record.ts';
import { type ModuleAnalysis, moduleTexts } from './resolved-module-read.ts';
import { detectSyntax } from './resolver-profile.ts';

export type { ModuleAnalysis } from './resolved-module-read.ts';

const utf8Encoder = new TextEncoder();

/**
 * What reading `bytes` and compiling them as CommonJS compute: the syntax detection of a `.js`;
 * the CommonJS analysis unless it or the function-body check of its text throws (the loader then
 * throws its own error, naming the file) — so a record also stands for that check
 * (`compileCjsFactory`'s `bodyChecked`). Undefined: neither.
 */
export function analyzeModule(path: string, bytes: Uint8Array): ModuleAnalysis | undefined {
  const js = path.endsWith('.js');
  if (!js && !path.endsWith('.cjs')) return undefined;
  const { compiled, cjs } = moduleTexts(bytes);
  const syntax = js ? detectSyntax(compiled) : undefined;
  let analysis: ModuleAnalysis['cjs'];
  try {
    analysis = analyzeCjsSource(cjs, path);
    assertCjsFunctionBody(analyzedCjsSource(cjs, analysis).source, '/m.js');
  } catch {
    analysis = undefined;
  }
  if (analysis === undefined) return syntax === undefined ? undefined : { syntax };
  return syntax === undefined ? { cjs: analysis } : { syntax, cjs: analysis };
}

/**
 * Computes and UTF-8 encodes the ESM transform plan record for template module `bytes` without
 * rendering the body (pack v5). Returns `undefined` if parsing or planning throws so live load
 * still throws Node's exact `SyntaxError`.
 */
export function planEsmModule(
  bytes: Uint8Array,
  markTopLevelAwaits = true,
): Uint8Array | undefined {
  const { compiled } = moduleTexts(bytes);
  try {
    let functionHelper = '';
    const plan = planEsm(
      compiled,
      markTopLevelAwaits,
      esmRoutingOnParsed(compiled, (name) => {
        functionHelper = name;
      }),
    );
    return utf8Encoder.encode(encodeEsmPlanRecord({ plan, functionHelper }));
  } catch {
    return undefined;
  }
}
