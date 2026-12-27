/**
 * `generate-node-assert.mjs` (ADR-0640): the vendored text is live Node v24.16.0's, and an edited
 * output reds the drift check.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUT, PINS, VENDOR, generate } from '../publishing/generate-node-assert.mjs';

describe('generate-node-assert', () => {
  it("the vendored files are live Node v24.16.0's text", () => {
    if (process.version !== 'v24.16.0') return; // CI runs v24.16.0; the sha256 pins hold elsewhere.
    const natives = (process as unknown as { binding(id: string): Record<string, string> }).binding(
      'natives',
    );
    for (const path of Object.keys(PINS).filter((name) => name !== 'LICENSE')) {
      const id = path.replace(/^lib\//, '').replace(/\.js$/, '');
      expect(readFileSync(join(VENDOR, path), 'utf8'), id).toBe(natives[id]);
    }
  });

  it('the committed output is what the generator writes; an edited one is refused', async () => {
    await expect(generate('--check')).resolves.toContain('node-assert --check');
    const out = mkdtempSync(join(tmpdir(), 'node-assert-'));
    try {
      cpSync(OUT, out, { recursive: true });
      const file = join(out, 'node-assert.js');
      writeFileSync(file, readFileSync(file, 'utf8').replace('myersDiff', 'myersDiffs'));
      await expect(generate('--check', { out })).rejects.toThrow(
        'node-assert drift: node-assert.js',
      );
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
