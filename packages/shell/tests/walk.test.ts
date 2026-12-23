/**
 * Tests for the recursive tree-walker of `grep -r`. Each case pins a specific failure mode:
 * deterministic name-sorted DFS order, files only, and propagation of a VfsError from a bad root.
 *
 * Seeded tree (under '/'):
 *   a/            (dir)
 *   a/b.txt       'B'
 *   a/c/          (dir)
 *   a/c/d.txt     'D'
 *   e.txt         'E'
 */

import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { walk } from '../src/commands/_walk.ts';

const enc = new TextEncoder();

function seed(): void {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/a/c', { recursive: true });
  fs.writeFileSync('/a/b.txt', enc.encode('B'));
  fs.writeFileSync('/a/c/d.txt', enc.encode('D'));
  fs.writeFileSync('/e.txt', enc.encode('E'));
  setSyncMirror(fs);
}

beforeEach(() => {
  resetSyncMirror();
  seed();
});
afterEach(() => resetSyncMirror());

it('yields files in deterministic name-sorted DFS order, root NOT yielded', () => {
  // Failure mode: nondeterministic backend order, or emitting the root itself.
  const paths = [...walk('/')].map((e) => e.path);
  expect(paths).toEqual(['/a/b.txt', '/a/c/d.txt', '/e.txt']);
});

it('files only: directories descended into but not yielded', () => {
  // Failure mode: leaking dir entries.
  const entries = [...walk('/')];
  expect(entries.map((e) => e.name)).toEqual(['b.txt', 'd.txt', 'e.txt']);
});

it('propagates a VfsError when the root does not exist', () => {
  // Failure mode: swallowing ENOENT (caller can no longer map it to stderr/exit).
  expect(() => [...walk('/nope')]).toThrow(VfsError);
});
