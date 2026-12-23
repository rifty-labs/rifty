/**
 * `generate-node-http.mjs` (ADR-0580 conveyor): the vendored text is live Node v24.16.0's, whole
 * modules reach esbuild byte for byte, the committed output is the generator's (drift), and the
 * slice of `_http_server` keeps the class chain Node's own statements build.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENDOR as EVENTS_VENDOR } from '../publishing/generate-node-events.mjs';
import { PINS, VENDOR, WHOLE, generate } from '../publishing/generate-node-http.mjs';

const LIVE = process.version === 'v24.16.0'; // CI runs v24.16.0; the sha256 pins hold elsewhere.

describe('generate-node-http', () => {
  it("the vendored files are live Node v24.16.0's text", async () => {
    if (!LIVE) return;
    const natives = (process as unknown as { binding(id: string): Record<string, string> }).binding(
      'natives',
    );
    for (const path of Object.keys(PINS)) {
      const id = path.replace(/^lib\//, '').replace(/\.js$/, '');
      expect(await readFile(join(VENDOR, path), 'utf8'), id).toBe(natives[id]);
    }
  });

  it('the committed output is what the generator writes; whole modules unedited, the slice linked', async () => {
    const { built } = await generate('--check');
    const modules = built.modules as { id: string; kind: string; text: string }[];
    expect(modules.filter((m) => m.kind === 'whole').map((m) => m.id)).toEqual([...WHOLE].sort());
    for (const { id, kind, text } of modules) {
      if (kind !== 'whole') continue;
      const vendor = `lib/${id}.js` in PINS ? VENDOR : EVENTS_VENDOR; // `internal/assert`: events'
      expect(text, id).toBe(await readFile(join(vendor, `lib/${id}.js`), 'utf8'));
    }
    const server = modules.find((m) => m.id === '_http_server')?.text;
    expect(server).toContain(
      'ObjectSetPrototypeOf(ServerResponse.prototype, OutgoingMessage.prototype);\nObjectSetPrototypeOf(ServerResponse, OutgoingMessage);\n',
    );
  });
});
