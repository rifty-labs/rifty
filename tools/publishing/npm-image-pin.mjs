// The npm image's two pins (ADR-0612, ADR-0684): the decoded size and SHA-256 the Worker checks
// (`npm-image.ts`) and the shipped gzip (`esbuild-legacy-retirement.mjs`). The image holds the
// loader's analysis of npm's files, so a change to that analysis changes it too; its table line
// must fit one `npm.analysis` reply. `node tools/publishing/npm-image-pin.mjs` checks the decoded
// pins (static `pr:check` lane `check:npm-image-pin`): any machine builds those bytes. The gzip's
// bytes are the machine's zlib (its header names the OS): CI's build stage checks that pin
// (`check:esbuild-legacy-retirement`). `--write` re-pins all three.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { buildNpmImage, bundledModule } from './npm-image.mjs';

const KERNEL = (file) =>
  fileURLToPath(new URL(`../../packages/kernel/src/ipc/${file}`, import.meta.url));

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

/**
 * The files whose pins differ from this tree's image, with the text each should hold: the decoded
 * image's, and with `gzip` the shipped gzip's too.
 */
function npmImagePinDrift({ gzip = false } = {}) {
  const gz = buildNpmImage();
  const decoded = gunzipSync(gz);
  const out = new Map();
  for (const [file, pattern, pin] of gzip ? pins : pins.filter(([file]) => file === WORKER)) {
    const text = out.get(file) ?? readFileSync(file, 'utf8');
    if (!pattern.test(text)) throw new Error(`npm image pin not found in ${file.pathname}`);
    out.set(file, text.replace(pattern, pin(gz, decoded)));
  }
  for (const [file, text] of out) if (text === readFileSync(file, 'utf8')) out.delete(file);
  return out;
}

/** What one sync-ring reply carries: every guest Worker's ring has the kernel's default. */
const replyCapacity = () => bundledModule(KERNEL('sab-ring.ts')).DEFAULT_PAYLOAD_CAPACITY;

/** The image's analysis table line (its second line), as `npm.analysis` replies it. */
export function npmImageTable() {
  const decoded = gunzipSync(buildNpmImage());
  const end = decoded.indexOf(10);
  return new Uint8Array(decoded.subarray(end + 1, decoded.indexOf(10, end + 1)));
}

/** Why `table` is no one reply of a sync ring of `capacity` (default: the kernel's); null: it is. */
export function tableReplyOverflow(table, capacity = replyCapacity()) {
  const { encodeBinaryReply } = bundledModule(KERNEL('sync-rpc.ts'));
  const frame = encodeBinaryReply(table).byteLength;
  if (frame <= capacity) return null;
  return [
    `npm image analysis table: ${table.byteLength} B, a reply frame of ${frame} B;`,
    `one \`npm.analysis\` reply carries ${capacity} B (kernel DEFAULT_PAYLOAD_CAPACITY).`,
    'Over it every guest computes as without a table: shrink the table or the ring must grow.',
  ].join(' ');
}

export const NPM_IMAGE_PIN_HINT =
  'the npm image this tree builds is not the pinned one: the vendored npm or the loader analysis ' +
  'of its files (analyzeModule, ADR-0684) changed. Re-pin: pnpm npm-image:pin';

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const write = process.argv.includes('--write');
  const table = npmImageTable();
  const capacity = replyCapacity();
  const overflow = tableReplyOverflow(table, capacity);
  if (overflow !== null) {
    console.error(overflow);
    process.exit(1);
  }
  const drift = npmImagePinDrift({ gzip: write });
  if (write) for (const [file, text] of drift) writeFileSync(file, text);
  else if (drift.size > 0) {
    console.error(`${NPM_IMAGE_PIN_HINT}\n${[...drift.keys()].map((f) => f.pathname).join('\n')}`);
    process.exit(1);
  } else
    console.log(
      `npm image pins hold; analysis table ${table.byteLength} B, one reply carries ${capacity} B`,
    );
}
