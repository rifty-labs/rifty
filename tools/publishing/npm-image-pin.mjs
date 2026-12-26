// The npm image's two pins (ADR-0612, ADR-0684): the decoded size and SHA-256 the Worker checks
// (`npm-image.ts`) and the shipped gzip (`esbuild-legacy-retirement.mjs`). The image holds the
// loader's analysis of npm's files, so a change to that analysis changes it too.
// `node tools/publishing/npm-image-pin.mjs` checks; `--write` re-pins.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildNpmImage } from './npm-image.mjs';

const WORKER = new URL('../../packages/workbench/src/workers/npm-image.ts', import.meta.url);
const ASSETS = new URL('../checks/esbuild-legacy-retirement.mjs', import.meta.url);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const pins = [
  [WORKER, /const decodedSize = [\d_]+;/, (_, d) => `const decodedSize = ${grouped(d.length)};`],
  [
    WORKER,
    /const digest = 'sha256:[0-9a-f]{64}';/,
    (_, d) => `const digest = 'sha256:${sha256(d)}';`,
  ],
  [
    ASSETS,
    /('npm-11\.21\.3\.bin': \{\n\s+bytes: )[\d_]+(,\n\s+sha256: ')[0-9a-f]{64}(')/,
    (gz) => `$1${grouped(gz.length)}$2${sha256(gz)}$3`,
  ],
];

function grouped(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
}

/** The files whose pins differ from this tree's image, with the text each should hold. */
export function npmImagePinDrift() {
  const gz = buildNpmImage();
  const decoded = gunzipSync(gz);
  const out = new Map();
  for (const [file, pattern, pin] of pins) {
    const text = out.get(file) ?? readFileSync(file, 'utf8');
    if (!pattern.test(text)) throw new Error(`npm image pin not found in ${file.pathname}`);
    out.set(file, text.replace(pattern, pin(gz, decoded)));
  }
  for (const [file, text] of out) if (text === readFileSync(file, 'utf8')) out.delete(file);
  return out;
}

export const NPM_IMAGE_PIN_HINT =
  'the npm image this tree builds is not the pinned one: the vendored npm or the loader analysis ' +
  'of its files (analyzeModule, ADR-0684) changed. Re-pin: pnpm npm-image:pin';

if (import.meta.url === `file://${process.argv[1]}`) {
  const drift = npmImagePinDrift();
  if (process.argv.includes('--write')) for (const [file, text] of drift) writeFileSync(file, text);
  else if (drift.size > 0) {
    console.error(`${NPM_IMAGE_PIN_HINT}\n${[...drift.keys()].map((f) => f.pathname).join('\n')}`);
    process.exit(1);
  }
}
