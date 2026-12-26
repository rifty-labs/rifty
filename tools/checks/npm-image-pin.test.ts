/** The npm image's pins hold for the image this tree builds (ADR-0612, ADR-0684). */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  NPM_IMAGE_PIN_HINT,
  npmImageTable,
  tableReplyOverflow,
} from '../publishing/npm-image-pin.mjs';
import { PROCESS_BLIND, STAGES } from './pr-check.mjs';

const LANE = 'check:npm-image-pin';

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
