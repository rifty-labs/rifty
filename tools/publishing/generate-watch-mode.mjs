// `node --watch` as the file a process with that option, or its child, reads (ADR-0640, ADR-0734) →
// runtime-js `builtins/watch-mode/generated/watch-mode.js`: `builtins/watch-mode/watch-mode.ts`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

await generateHostScript({
  name: 'watch-mode.js',
  entry: 'builtins/watch-mode/watch-mode.ts',
  exported: 'watchMode',
  host: {},
  assetUrl: 'watchModeAssetUrl',
  sourceURL: 'node:internal/main/watch_mode',
  generator: 'generate-watch-mode.mjs',
  command: 'watch-mode:generate',
  notice:
    '// Port of Node.js v24.16.0, Copyright Node.js contributors, MIT (THIRD_PARTY_NOTICES.md).\n',
});
