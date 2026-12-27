/**
 * `generate-node-internals.mjs` (ADR-0580 conveyor): the realm's one copy of Node's
 * `internal/{assert,errors,validators}`. The committed output is the generator's; each statement is an
 * upstream one in upstream order; no other set carries or misses any of it (`node-internals.mjs`).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENDOR } from '../publishing/generate-node-events.mjs';
import { PRELUDE, generate } from '../publishing/generate-node-internals.mjs';
import { CODES, INTERNALS } from '../publishing/node-internals.mjs';
import { acorn, buildModuleSet, loaderSource } from '../publishing/node-module-set.mjs';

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
const { modules } = built as { modules: { id: string; kind: string; text: string }[] };

/** As in `node-events-generator.test.ts`: what esbuild's print renames, a nested name each. */
const RENAMED = [
  'Error2',
  'HideStackFramesError2',
  'Symbol2',
  'TypeError2',
  'err2',
  'genericNodeError2',
  'require2',
];

describe('generate-node-internals', () => {
  it('carries the listed modules, each once', () => {
    expect(modules.map((m) => m.id).sort()).toEqual(Object.keys(INTERNALS).sort());
  });

  it("refuses a primordial that is none of Node's", () => {
    const set = { modules: [], found: { bindings: {}, internalBindings: [] } };
    const source = (primordials: string[]) => () => loaderSource('x', 'f', { ...set, primordials });
    expect(source(['ArrayPrototypePush'])).not.toThrow();
    expect(source(['ArrayPrototypePush', 'NoSuch'])).toThrow('x: no primordial NoSuch');
  });

  it('upstream statements, unedited, in upstream order', async () => {
    for (const { id, kind, text } of modules) {
      const vendored = await upstream(id);
      if (kind === 'whole') {
        expect(text, id).toBe(vendored);
        continue;
      }
      const all = statements(vendored);
      const own = statements((PRELUDE as Record<string, string>)[id] as string);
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

  it('reads no `process`: whose it is asks nobody', () => {
    // Names, not the text of a message.
    const names = (text: string) =>
      [...acorn.tokenizer(text, { ecmaVersion: 'latest' })]
        .map((token) => token as unknown as { value?: unknown; type: { label: string } })
        .filter(({ type }) => type.label === 'name');
    for (const { id, text } of modules)
      expect(
        names(text).filter(({ value }) => value === 'process'),
        id,
      ).toEqual([]);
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
    const code = (files as Record<string, string>)['node-errors.js']?.replace(
      /^\/\/.*\n/gm,
      '',
    ) as string;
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
    await expect(set(root, { prelude: PRELUDE })).rejects.toThrow(
      "probe: carries its own internal/errors; bind them to io's nodeInternals",
    );
    await expect(set(root, {})).resolves.toBeDefined();
  });

  it('nor one that reads a name or a code the copy does not have', async () => {
    await expect(
      set("const { formatList, AbortError } = require('internal/errors');\n", {}),
    ).rejects.toThrow(
      'probe: not in tools/publishing/node-internals.mjs: internal/errors formatList;',
    );
    await expect(
      set("const { codes: { ERR_DIR_CLOSED } } = require('internal/errors');\n", {}),
    ).rejects.toThrow('probe: not in tools/publishing/node-internals.mjs: ERR_DIR_CLOSED;');
    await expect(
      set("throw new (require('internal/errors').codes.ERR_INVALID_ARG_TPYE)();\n", {}),
    ).rejects.toThrow('probe: not in tools/publishing/node-internals.mjs: ERR_INVALID_ARG_TPYE;');
    await expect(
      set("throw new (require('internal/errors').codes.ERR_INVALID_ARG_TYPE_)();\n", {}),
    ).rejects.toThrow('probe: not in tools/publishing/node-internals.mjs: ERR_INVALID_ARG_TYPE_;');
    // Registered over several lines upstream.
    await expect(
      set("throw new (require('internal/errors').codes.ERR_LOADER_CHAIN_INCOMPLETE)();\n", {}),
    ).rejects.toThrow(
      'probe: not in tools/publishing/node-internals.mjs: ERR_LOADER_CHAIN_INCOMPLETE;',
    );
  });

  it('nor one that reads a name in brackets', async () => {
    const missing =
      'probe: not in tools/publishing/node-internals.mjs: internal/errors formatList;';
    await expect(set("require('internal/errors')['formatList']();\n", {})).rejects.toThrow(missing);
    await expect(
      set("let errors;\n(errors ??= require('internal/errors')).formatList();\n", {}),
    ).rejects.toThrow(missing);
    await expect(
      set("const { [`formatList`]: list } = require('internal/errors');\nlist();\n", {}),
    ).rejects.toThrow('internal/errors [computed]');
    await expect(
      set("const errors = require('internal/errors');\nerrors?.formatList();\n", {}),
    ).rejects.toThrow(missing);
    await expect(
      set("const errors = require('internal/errors');\nerrors['formatList']();\n", {}),
    ).rejects.toThrow(missing);
    await expect(
      set("const errors = require('internal/errors');\nerrors[name]();\n", {}),
    ).rejects.toThrow('internal/errors [computed]');
  });
});
