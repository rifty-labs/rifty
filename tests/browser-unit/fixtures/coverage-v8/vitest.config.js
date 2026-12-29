import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['*.check.*'],
    coverage: { include: ['shapes.ts', 'label.js'], reporter: ['text', 'lcovonly', 'json'] },
  },
});
