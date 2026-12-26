import { afterEach, expect, it } from 'vitest';
import {
  installNodeStartupOptions,
  nodeStartupOptions,
  tellUndelivered,
} from '../internal/node-startup-options.ts';
import { defineSourceMaps } from './process-source-maps.ts';

const started = (...options: string[]) => {
  installNodeStartupOptions(new Map(options.map((name) => [name, true])));
  const told: string[] = [];
  const process = {
    emitWarning: (message: string, { code }: { code: string }) => void told.push(code, message),
  } as unknown as NodeJS.Process & Parameters<typeof defineSourceMaps>[0];
  defineSourceMaps(process);
  return { process, told };
};
afterEach(() => installNodeStartupOptions(new Map()));

it('says once a program that traces are not mapped, only when the maps are turned on', () => {
  const { process, told } = started();
  process.setSourceMapsEnabled(false);
  expect(told).toEqual([]);
  process.setSourceMapsEnabled(true);
  process.setSourceMapsEnabled(false);
  process.setSourceMapsEnabled(true);
  expect(told).toEqual(['RIFTY_SOURCE_MAPS', expect.stringContaining('not mapped yet')]);
});

it('stays silent where the option or another thread of the process has said it', () => {
  const maps = new Map([['--enable-source-maps', 'not mapped']]);
  const lines: string[] = [];
  const byOption = started('--enable-source-maps');
  tellUndelivered(maps, (line) => lines.push(line));
  expect(byOption.process.sourceMapsEnabled).toBe(true);
  byOption.process.setSourceMapsEnabled(true);
  expect(byOption.told).toEqual([]);
  expect(lines).toHaveLength(1);

  const { process, told } = started();
  const mapsTold = nodeStartupOptions().mapsTold();
  installNodeStartupOptions(new Map(), mapsTold); // a Worker's
  process.setSourceMapsEnabled(true);
  installNodeStartupOptions(new Map(), mapsTold);
  process.setSourceMapsEnabled(true);
  installNodeStartupOptions(new Map(), mapsTold);
  tellUndelivered(maps, (line) => lines.push(line));
  expect(told).toHaveLength(2);
  expect(lines).toHaveLength(1);
});

it("starts the next program of the realm from its own option, not from the last one's switch", () => {
  started('--enable-source-maps').process.setSourceMapsEnabled(false);
  expect(started('--enable-source-maps').process.sourceMapsEnabled).toBe(true);
  started().process.setSourceMapsEnabled(true);
  expect(started().process.sourceMapsEnabled).toBe(false);
});
