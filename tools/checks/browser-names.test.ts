import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ON_PURPOSE, browserNames } from './browser-names.mjs';

it("Workbench worker graphs: the browser's names are read off browserGlobals()", async () => {
  expect([...(await browserNames()).keys()].sort()).toEqual(Object.keys(ON_PURPOSE).sort());
}, 60_000);

it('reds on the read that sent a key to the registry proxy, and on each other way to write it', async () => {
  const file = 'packages/workbench/src/glue/npm-registries.ts';
  const text = readFileSync(file, 'utf8');
  const right = 'browserGlobals().location?.href;';
  expect(text).toContain(right);
  const extra = [
    'export const bare = () => location.href;',
    'export const cast = () => (globalThis as { caches?: unknown }).caches;',
    'export const taken = () => { const { origin: at } = globalThis; return at; };',
    'export const own = (self: { fonts: 1 }) => self.fonts;',
  ].join('\n');
  const sources = { [file]: `${text.replace(right, 'globalThis.location?.href;')}\n${extra}\n` };
  const found = [...(await browserNames({ sources }))].filter(([at]) => at.startsWith(file));
  const line = text.slice(0, text.indexOf(right)).split('\n').length;
  const end = text.split('\n').length + 1;
  expect(found).toEqual([
    [`${file} location`, [line, end]],
    [`${file} caches`, [end + 1]],
    [`${file} origin`, [end + 2]],
  ]);
}, 60_000);

it("reads the modules a Worker entry built as one file inlines (they are not the outer graph's inputs)", async () => {
  const file = 'packages/workbench/src/workers/no-coi-worker.ts';
  const found = [...(await browserNames()).keys()].filter((at) => at.startsWith(file));
  expect(found.sort()).toEqual([`${file} name`, `${file} reportError`]);
}, 60_000);
