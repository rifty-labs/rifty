/**
 * The table line of an image's files (ADR-0684), written at the image's build
 * (`tools/publishing/npm-image.mjs` bundles this file): what `analysisTableLookup` reads.
 */
import { sha512Base64 } from './analysis-table.ts';
import { analyzeModule } from './module-analysis.ts';
import type { ModuleAnalysis } from './resolved-module-read.ts';

/** `files` (absolute guest paths): every `.js` / `.cjs` with an analysis, keyed by its path. */
export function analysisTableText(
  files: Iterable<readonly [path: string, bytes: Uint8Array]>,
): string {
  const table: Record<string, readonly [string, number, ModuleAnalysis]> = {};
  for (const [path, bytes] of files) {
    const analysis = analyzeModule(path, bytes);
    if (analysis !== undefined) table[path] = [sha512Base64(bytes), bytes.length, analysis];
  }
  return JSON.stringify(table);
}
