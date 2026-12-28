import { defineConfig } from 'vitest/config';

// A slow test gets a line of its own: that is timing.
const slowTestThreshold: number = 1e9;
export default defineConfig({
  test: { slowTestThreshold, include: ['*.test.ts', '*.check.ts'] },
});
