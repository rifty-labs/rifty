/**
 * The event loop across an import job (ADR-0152, ADR-0594): every module loads synchronously
 * (ADR-0680), so the job itself holds nothing, and an evaluation suspended in top-level await is
 * pending work only through what it awaits (Node's rule).
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { activeRefs, resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { createModuleLoader } from './loader.ts';

afterEach(() => resetKeepalive());

describe('an import job holds nothing of its own', () => {
  it('a load holds nothing', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': JSON.stringify({ type: 'module' }),
      '/work/m.mjs': 'export const x = 1;\n',
    });

    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const p = loader.import('/work/m.mjs', '/work/m.mjs');
    expect(activeRefs()).toBe(0);
    await p;
    expect(activeRefs()).toBe(0);
  });

  it('an evaluation suspended in top-level await holds nothing of its own', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': JSON.stringify({ type: 'module' }),
      '/work/m.mjs': 'await new Promise(() => {});\n',
      '/work/d.mjs': 'export default import("./m.mjs");\n',
    });

    const loader = createModuleLoader(vfs, { cwd: '/work' });
    let settled = false;
    void loader.import('/work/d.mjs', '/work/d.mjs').then(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(true);
    expect(activeRefs()).toBe(0);
  });

  it('nor does one that rejects', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/package.json': JSON.stringify({ type: 'module' }),
    });

    const loader = createModuleLoader(vfs, { cwd: '/work' });
    await expect(loader.import('/work/missing.mjs', '/work/missing.mjs')).rejects.toBeDefined();
    expect(activeRefs()).toBe(0);
  });
});
