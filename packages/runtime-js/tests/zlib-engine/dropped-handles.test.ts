/**
 * ADR-0573 §6, Node's `MakeWeak`: a handle dropped without `close()` frees its zlib state when
 * collected, so later handles reuse the blocks (dropped-handles.mjs, its own Node process for
 * `--expose-gc`). Measured 2026-12-06: 5 rounds × 300 written deflate handles hold 85.5 MB of
 * linear memory after every round; without the registry 85.5 → 427 MB (×5).
 */
// The child process loads these; imported here so `vitest --changed` relates this test to them.
import '../../src/zlib-engine/engine';
import '../../src/zlib-engine/handle';
import '../../src/zlib-engine/wasm-bytes';
import './dropped-handles.mjs?raw';
import './finished-one-shot.mjs?raw';
import './kept-dictionary.mjs?raw';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./dropped-handles.mjs', import.meta.url));

describe('zlib-engine frees dropped handles (FinalizationRegistry)', () => {
  it(
    'five rounds of 300 dropped handles hold no more memory than the first',
    { timeout: 120_000 },
    () => {
      const sizes = JSON.parse(
        execFileSync(process.execPath, ['--expose-gc', '--import', 'tsx', SCRIPT, '5', '300'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      ) as number[];
      expect(sizes).toHaveLength(5);
      // Kept: every round's memory is the first round's; dropped kept: ×5 by the last round.
      expect(sizes.every((s) => s === sizes[0])).toBe(true);
    },
  );
});

describe('zlib-engine lets a finished one-shot Brotli call go', () => {
  it(
    'its handle and its output are collected (finished-one-shot.mjs)',
    { timeout: 120_000 },
    () => {
      const script = fileURLToPath(new URL('./finished-one-shot.mjs', import.meta.url));
      const kept = execFileSync(process.execPath, ['--expose-gc', '--import', 'tsx', script], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      // [handle, output] of a call alone, and of the last of three.
      expect(JSON.parse(kept)).toEqual([
        [false, false],
        [false, false],
      ]);
    },
  );
});

describe('a Brotli handle', () => {
  it('keeps no hold of the dictionary it copied (kept-dictionary.mjs)', { timeout: 60_000 }, () => {
    const script = fileURLToPath(new URL('./kept-dictionary.mjs', import.meta.url));
    const kept = execFileSync(process.execPath, ['--expose-gc', '--import', 'tsx', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(JSON.parse(kept)).toEqual([false, false]);
  });
});
