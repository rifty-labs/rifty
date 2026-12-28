import { type AssetFile, atLoad, loadScript } from '../../internal/asset-file.ts';
import { nodeComparisonsUrl } from './generated/asset-url.ts';

export interface Comparisons {
  /** Loose: `assert.deepEqual`. */
  isDeepEqual(a: unknown, b: unknown): boolean;
  /** `assert.deepStrictEqual`, `util.isDeepStrictEqual`. */
  isDeepStrictEqual(a: unknown, b: unknown, skipPrototype?: unknown): boolean;
  /** `assert.partialDeepStrictEqual`. */
  isPartialStrictEqual(a: unknown, b: unknown): boolean;
}
export interface NodeComparisonsHost {
  readonly primordials: Readonly<Record<string, unknown>>;
  readonly internalBinding: (id: string) => unknown;
  readonly bind: (id: string) => unknown;
  readonly process: object;
}

const FILE: AssetFile = {
  name: 'node-comparisons.js',
  neededBy: 'assert.deepEqual / util.isDeepStrictEqual',
  sibling: atLoad(nodeComparisonsUrl),
};

/** `generated/node-comparisons.js` over its bindings; the isolate guest, which has no file, holds the text here. */
export const nodeComparisonsOver = (host: NodeComparisonsHost): Comparisons =>
  loadScript<Comparisons>(FILE, host);
