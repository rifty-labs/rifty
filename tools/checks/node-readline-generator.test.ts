/**
 * `generate-node-readline.mjs` (ADR-0580 conveyor): the vendored text is live Node v24.16.0's,
 * whole modules reach esbuild byte for byte, and the committed output is the generator's (drift).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENDOR as EVENTS_VENDOR } from '../publishing/generate-node-events.mjs';
import { PINS, VENDOR, WHOLE, generate } from '../publishing/generate-node-readline.mjs';

const LIVE = process.version === 'v24.16.0'; // CI runs v24.16.0; the sha256 pins hold elsewhere.
const binding = (id: string): unknown =>
  (process as unknown as { binding(id: string): unknown }).binding(id);

describe('generate-node-readline', () => {
  it("the vendored files are live Node v24.16.0's text", async () => {
    if (!LIVE) return;
    const natives = binding('natives') as Record<string, string>;
    for (const path of Object.keys(PINS)) {
      const id = path.replace(/^lib\//, '').replace(/\.js$/, '');
      expect(await readFile(join(VENDOR, path), 'utf8'), id).toBe(natives[id]);
    }
  });

  it('the committed output is what the generator writes (drift check); whole modules unedited', async () => {
    if (!LIVE) return;
    const { built } = await generate('--check');
    const modules = built.modules as { id: string; kind: string; text: string }[];
    expect(modules.filter((m) => m.kind === 'whole').map((m) => m.id)).toEqual([...WHOLE].sort());
    for (const { id, kind, text } of modules) {
      if (kind !== 'whole') continue;
      const vendor = `lib/${id}.js` in PINS ? VENDOR : EVENTS_VENDOR; // `internal/assert`: events'
      expect(text, id).toBe(await readFile(join(vendor, `lib/${id}.js`), 'utf8'));
    }
  });
});
