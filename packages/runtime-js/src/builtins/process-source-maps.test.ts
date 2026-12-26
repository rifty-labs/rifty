import { afterEach, expect, it } from 'vitest';
import { startSourceMaps } from '../source-maps/index.ts';
import { defineSourceMaps } from './process-source-maps.ts';

const process = {} as NodeJS.Process;
defineSourceMaps(process);
afterEach(() => startSourceMaps(false));

it("starts the next program of the realm from its own option, not from the last one's switch", () => {
  startSourceMaps(true);
  expect(process.sourceMapsEnabled).toBe(true);
  process.setSourceMapsEnabled(false);
  startSourceMaps(true);
  expect(process.sourceMapsEnabled).toBe(true);
  startSourceMaps(false);
  expect(process.sourceMapsEnabled).toBe(false);
});
