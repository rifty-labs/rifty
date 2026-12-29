/**
 * `generate-node-test.mjs` (ADR-0640): the vendored text is live Node v24.16.0's, and an edited
 * output reds the drift check.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUT, PINS, VENDOR, generate } from '../publishing/generate-node-test.mjs';

describe('generate-node-test', () => {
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
    await expect(generate('--check')).resolves.toContain('node-test --check');
    const out = mkdtempSync(join(tmpdir(), 'node-test-'));
    try {
      cpSync(OUT, out, { recursive: true });
      const file = join(out, 'node-test.js');
      writeFileSync(file, readFileSync(file, 'utf8').replace('kFilterArgs', 'myersDiffs'));
      await expect(generate('--check', { out })).rejects.toThrow('node-test drift: node-test.js');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
