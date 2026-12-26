import { expect } from '@playwright/test';

export const BUSY = ['loop', 'promises', 'timers', 'files', 'blobs'];

/** A program works 200 ms in each of `BUSY` and `server`; the machine may run it slower. */
export function expectCpuUsage(printed: string, names: readonly string[]): void {
  const seen = JSON.parse(printed) as Record<string, [number, number]>;
  expect(Object.keys(seen)).toEqual(names);
  for (const [name, [user, system]] of Object.entries(seen)) {
    const shown = `${name}: ${printed}`;
    // physical: observed 201–251 ms of work, 1–2 ms at rest (Chromium 148 linux-x64, 3 runs, 2026-12-25)
    if (BUSY.includes(name) || name === 'server') expect(user, shown).toBeGreaterThanOrEqual(100);
    else if (name === 'syncFiles') expect(user + system, shown).toBeGreaterThan(0);
    else expect(user + system, shown).toBeLessThanOrEqual(100);
  }
}
