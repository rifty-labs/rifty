/** The npm image's pins hold for the image this tree builds (ADR-0612, ADR-0684). */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  NPM_IMAGE_PIN_HINT,
  npmImageTable,
  tableReplyOverflow,
} from '../publishing/npm-image-pin.mjs';
import { PROCESS_BLIND, STAGES } from './pr-check.mjs';

const LANE = 'check:npm-image-pin';
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const WORKER = 'packages/workbench/src/workers/npm-image.ts';
const ASSETS = 'tools/checks/esbuild-legacy-retirement.mjs';

/**
 * This tree with its pins' two files copied into a temporary one and `edit`ed: the lane's command
 * run there, unchanged (the rest of the tree is linked).
 */
function laneWith(edit: (file: string, text: string) => string) {
  const root = mkdtempSync(join(tmpdir(), 'npm-image-pin-'));
  try {
    for (const linked of [
      'node_modules',
      'packages/runtime-js',
      'packages/kernel',
      'tools/node-parity-runner',
    ]) {
      mkdirSync(dirname(join(root, linked)), { recursive: true });
      symlinkSync(join(REPO, linked), join(root, linked));
    }
    for (const file of ['tools/publishing/npm-image-pin.mjs', 'tools/publishing/npm-image.mjs']) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(join(REPO, file), join(root, file));
    }
    let edited = 0;
    for (const file of [WORKER, ASSETS]) {
      const text = readFileSync(join(REPO, file), 'utf8');
      const copy = edit(file, text);
      if (copy !== text) edited++;
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), copy);
    }
    expect(edited).toBe(1);
    return spawnSync(process.execPath, ['tools/publishing/npm-image-pin.mjs'], {
      cwd: root,
      encoding: 'utf8',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('pins the npm image this tree builds, before a push: a static `pr:check` lane', () => {
  expect(STAGES.static).toContain(LANE);
  expect(PROCESS_BLIND.has(LANE)).toBe(true);
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(pkg.scripts[LANE]).toBe('node tools/publishing/npm-image-pin.mjs');
  // The lane's own command, as `pr:check` runs it: a pin that drifted exits 1 with the hint.
  const run = spawnSync(process.execPath, ['tools/publishing/npm-image-pin.mjs'], {
    cwd: new URL('../..', import.meta.url),
    encoding: 'utf8',
  });
  expect(run.stderr, NPM_IMAGE_PIN_HINT).toBe('');
  expect(run.status).toBe(0);
  // It checked: a CLI that never ran prints nothing.
  expect(run.stdout).toMatch(
    /^npm image pins hold; analysis table \d+ B, one reply carries \d+ B\n$/u,
  );
}, 60_000);

it('reds on a stale pin of the decoded image, with the cause and the fix', () => {
  const run = laneWith((file, text) =>
    file === WORKER ? text.replace(/const decodedSize = [\d_]+;/u, 'const decodedSize = 1;') : text,
  );
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(NPM_IMAGE_PIN_HINT);
  expect(run.stderr).toContain(`/${WORKER}`);
}, 60_000);

it('leaves the shipped gzip’s pin to the build stage: its bytes are the machine’s zlib', () => {
  // zlib writes the build OS into the header (3 Linux, 19 macOS, 10 Windows); the decoded pins
  // stand for the whole image, table included.
  const run = laneWith((file, text) =>
    file === ASSETS
      ? text.replace(
          /('npm-11\.21\.3\.bin': \{\n\s+bytes: [\d_]+,\n\s+sha256: ')[0-9a-f]{64}/u,
          `$1${'0'.repeat(64)}`,
        )
      : text,
  );
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  expect(run.stdout).toMatch(/^npm image pins hold/u);
}, 60_000);

it('the table line is one `npm.analysis` reply: the ring’s capacity bounds it', () => {
  const table = npmImageTable();
  expect(tableReplyOverflow(table)).toBeNull();
  // One byte under the frame: the message names both numbers and the fix.
  const message = tableReplyOverflow(table, table.byteLength);
  expect(message).toContain(`${table.byteLength} B, a reply frame of ${table.byteLength + 1} B`);
  expect(message).toContain(
    `reply carries ${table.byteLength} B (kernel DEFAULT_PAYLOAD_CAPACITY)`,
  );
}, 60_000);
