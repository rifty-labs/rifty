// Node's option table and command-line parser as a file the first `node` line with options reads
// (ADR-0640) → runtime-js `internal/node-options/generated/node-options.js`: `internal/node-options/options.ts`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

await generateHostScript({
  name: 'node-options.js',
  entry: 'internal/node-options/options.ts',
  exported: 'nodeOptions',
  host: {
    '@riftydev/io': ['primordials', 'NotImplementedError'],
    acorn: ['Parser', 'getLineInfo', 'parse', 'tokTypes', 'tokenizer'],
    '../../internal/host-function.ts': ['HostFunction'],
  },
  // Pure functions of a text: `vm-engine.js` has its own.
  copies: ['../../builtins/vm/context-syntax.ts', '../../builtins/vm/context-text.ts'],
  assetUrl: 'nodeOptionsAssetUrl',
  sourceURL: 'node:internal/options',
  generator: 'generate-node-options.mjs',
  command: 'node-options:generate',
  notice:
    '// Port of Node.js v24.16.0, Copyright Node.js contributors, MIT (THIRD_PARTY_NOTICES.md).\n',
});
