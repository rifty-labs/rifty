/**
 * `generate-node-internals.mjs` (ADR-0580 conveyor): the realm's one copy of Node's
 * `internal/{assert,errors,util,validators}`. The committed output is the generator's; each statement is an
 * upstream one in upstream order; no other set carries or misses any of it (`node-internals.mjs`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENDOR } from '../publishing/generate-node-events.mjs';
import { SETS, generate } from '../publishing/generate-node-internals.mjs';
import { CODES, INTERNALS } from '../publishing/node-internals.mjs';
import { acorn, buildModuleSet } from '../publishing/node-module-set.mjs';

type Statement = { start: number; end: number };
const statements = (text: string): string[] =>
  (
    acorn.parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    }) as unknown as { body: Statement[] }
  ).body.map((st) => text.slice(st.start, st.end));
const upstream = (id: string) => readFile(join(VENDOR, `lib/${id}.js`), 'utf8');
const { built, files } = await generate('--check');
const modules = Object.entries(built.sets).flatMap(([label, set]) =>
  (set as { modules: { id: string; kind: string; text: string }[] }).modules.map((m) => ({
    label,
    ...m,
  })),
);

/** As in `node-events-generator.test.ts`: what esbuild's print renames, a nested name each. */
const RENAMED = [
  'Error2',
  'HideStackFramesError2',
  'Object2',
  'Promise2',
  'Symbol2',
  'TypeError2',
  'Uint8Array2',
  'WeakSet2',
  'err2',
  'fn2',
  'genericNodeError2',
  'getStringWidth2',
  'i2',
  'indentation2',
  'index2',
  'join2',
  'point2',
  'require2',
];

describe('generate-node-internals', () => {
  it('carries the listed modules, each once', () => {
    expect(modules.map((m) => m.id).sort()).toEqual(Object.keys(INTERNALS).sort());
  });

  it('upstream statements, unedited, in upstream order', async () => {
    for (const { label, id, kind, text } of modules) {
      const vendored = await upstream(id);
      if (kind === 'whole') {
        expect(text, id).toBe(vendored);
        continue;
      }
      const all = statements(vendored);
      const { prelude } = SETS[label as keyof typeof SETS];
      const own = statements((prelude as Record<string, string>)[id] as string);
      let at = -1;
      for (const st of statements(text)) {
        const found = all.indexOf(st, at + 1);
        if (found !== -1) {
          at = found;
          continue;
        }
        const frame =
          st === "'use strict';" ||
          /^const \{[\s\w,]*\} = primordials;$/.test(st) ||
          own.includes(st) ||
          /^module\.exports = \{ [\w, ]+ \};$/.test(st);
        expect(frame, `${id}: neither upstream nor frame: ${st.slice(0, 120)}`).toBe(true);
      }
    }
  });

  it('every listed code is registered', () => {
    const errors = modules.find((m) => m.id === 'internal/errors')?.text as string;
    expect(CODES.filter((code) => !errors.includes(`E('${code}'`))).toEqual([]);
  });

  it("esbuild's print renames only the pinned set", async () => {
    const vendored = new Set<string>();
    for (const { id } of modules)
      for (const name of (await upstream(id)).match(/\b[A-Za-z_$][\w$]*\b/g) ?? [])
        vendored.add(name);
    const print = Object.keys(SETS).map(
      (label) => (files as Record<string, string>)[`${label}.js`],
    );
    const code = print.join('\n').replace(/^\/\/.*\n/gm, '');
    const added = [...new Set(code.match(/\b[A-Za-z_$][\w$]*\b/g))].filter(
      (n) => !vendored.has(n) && /\d$/.test(n) && vendored.has(n.replace(/\d+$/, '')),
    );
    expect(added.sort()).toEqual(RENAMED);
  });

  const set = (root: string, options: object) =>
    buildModuleSet({
      label: 'probe',
      roots: ['root'],
      read: async (id: string) => (id === 'root' ? root : await upstream(id)),
      isWhole: (id: string) => id === 'root',
      prelude: {},
      expected: {},
      ...options,
    });

  it('a set that carries a module of the list does not generate', async () => {
    const root = "const { codes: { ERR_INVALID_THIS } } = require('internal/errors');\n";
    await expect(set(root, { prelude: SETS['node-errors'].prelude })).rejects.toThrow(
      "probe: carries its own internal/errors; bind them to io's nodeInternals",
    );
    await expect(set(root, {})).resolves.toBeDefined();
  });

  it('nor one that reads a name or a code the copy does not have', async () => {
    await expect(
      set("const { getCWDURL, once } = require('internal/util');\n", {}),
    ).rejects.toThrow(
      'probe: not in tools/publishing/node-internals.mjs: internal/util getCWDURL;',
    );
    await expect(
      set("const { codes: { ERR_DIR_CLOSED } } = require('internal/errors');\n", {}),
    ).rejects.toThrow('probe: not in tools/publishing/node-internals.mjs: ERR_DIR_CLOSED;');
  });
});
