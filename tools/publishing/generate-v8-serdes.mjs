// V8's value serializer as the file the first `v8.Serializer` or `Deserializer` made reads (ADR-0640) →
// runtime-js `builtins/v8-serdes/generated/v8-serdes.js`: `builtins/v8-serdes/codec.ts`. What it shares
// with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `v8-serdes/classes.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io': ['Buffer', 'primordials'],
  '../util-types.ts': ['types'],
  '../../internal/primordial-error.ts': ['withCode'],
};

await generateHostScript({
  name: 'v8-serdes.js',
  entry: 'builtins/v8-serdes/codec.ts',
  exported: 'codec',
  host: HOST,
  assetUrl: 'v8SerdesAssetUrl',
  sourceURL: 'node:internal/v8/serdes',
  generator: 'generate-v8-serdes.mjs',
  command: 'v8-serdes:generate',
});
