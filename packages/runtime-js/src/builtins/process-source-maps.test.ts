import { afterEach, expect, it } from 'vitest';
import { installNodeStartupOptions, nodeStartupOptions } from '../internal/node-startup-options.ts';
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
  const byOption = started('--enable-source-maps');
  expect(byOption.process.sourceMapsEnabled).toBe(true);
  byOption.process.setSourceMapsEnabled(true);
  expect(byOption.told).toEqual([]);

  const { process, told } = started();
  const { mapsTold } = nodeStartupOptions();
  installNodeStartupOptions(new Map(), mapsTold); // a Worker's
  process.setSourceMapsEnabled(true);
  installNodeStartupOptions(new Map(), mapsTold);
  process.setSourceMapsEnabled(true);
  expect(told).toHaveLength(2);
});
