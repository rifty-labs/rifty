/**
 * What the edits' rendering gives over every kind of line end, hashed by group: recorded on `main`
 * fe984d80d3, before `applyEdits` looked for each terminator apart. `vitest -u` re-records an
 * intended change; its PR says which output moved and why.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { transformEsm } from '../src/module-loader/esm-ast.ts';
import { type EsmEdit, applyEdits, original } from '../src/module-loader/esm-edits.ts';

const LINE_ENDS = ['\n', '\r\n', '\r', '\u2028', '\u2029'] as const;
const PNPM = new URL('../../../tests/node_modules/pnpm/dist/', import.meta.url);

/** Every string of up to `length` characters over the letter and the four terminators. */
function texts(length: number): string[] {
  let last = [''];
  const all: string[] = [];
  for (let i = 0; i < length; i++) {
    last = last.flatMap((text) => ['a', '\n', '\r', '\u2028', '\u2029'].map((c) => text + c));
    all.push(...last);
  }
  return all;
}

const EDITS: Record<string, (start: number, end: number) => EsmEdit> = {
  wrap: (start, end) => ({ start, end, open: '(', close: ')' }),
  value: (start, end) => ({ start, end, open: '(', close: ').v', value: true }),
  replacement: (start, end) => ({ start, end, text: 'xy' }),
  read: (start, end) => ({ start, end, text: '(0,x.y)(', read: 3, call: 7 }),
  removal: (start, end) => ({ start, end, text: '' }),
};

/** A module with an edit of every producer, a wrapped name at a line's start and its end. */
const MODULE = [
  "import d, { a as b } from './x.mjs';",
  "import * as ns from './y.mjs'",
  'export default function f() { return b(d) + ns.z; }',
  "export { a } from './x.mjs';",
  'export const s = `t${b}',
  '`, t = await b',
  '/* c',
  '*/ ;b(1);',
  'const g = async () => { await b; return import.meta.url; };',
  '',
  "export * from './z.mjs'; throw new Error(String(b));",
];

/** What a program can see of a transform, or what it throws. */
function outcome(source: string): unknown {
  return [true, false].map((mark) => {
    try {
      const made = transformEsm(source, '/work/m.mjs', mark);
      const explicitNames = [...made.linkedExports.explicitNames];
      return { ...made, linkedExports: { ...made.linkedExports, explicitNames } };
    } catch (error) {
      return String(error);
    }
  });
}

const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);

describe('line ends: the output main gives', () => {
  it('every edit over every text of up to 5 characters', () => {
    const digests: Record<string, string> = {};
    for (const [kind, edit] of Object.entries(EDITS)) {
      const all = createHash('sha256');
      for (const text of texts(5))
        for (let start = 0; start < text.length; start++)
          for (let end = start + 1; end <= text.length; end++) {
            const applied = applyEdits(text, [[edit(start, end)]]);
            if (original(applied.body, applied.undo) !== text) throw new Error('not undone');
            all.update(JSON.stringify([text, start, end, applied]));
          }
      digests[kind] = all.digest('hex').slice(0, 20);
    }
    expect(digests).toMatchSnapshot();
  });

  it('two edits over every text of up to 4 characters', () => {
    const all = createHash('sha256');
    for (const text of texts(4))
      for (const first of Object.values(EDITS))
        for (const second of Object.values(EDITS))
          for (let cut = 1; cut < text.length; cut++)
            all.update(
              JSON.stringify([
                text,
                cut,
                applyEdits(text, [[first(0, cut)], [second(cut, text.length)]]),
              ]),
            );
    expect(all.digest('hex')).toMatchSnapshot();
  });

  it('a module with every producer’s edit, by line end', () => {
    const outcomes: Record<string, string> = {};
    const add = (name: string, source: string) => {
      outcomes[name] = hash(outcome(source));
    };
    for (const end of LINE_ENDS) {
      const name = JSON.stringify(end).replace(/[\u2028\u2029]/g, (c) =>
        c === '\u2028' ? 'LS' : 'PS',
      );
      add(`${name}`, MODULE.join(end));
      add(`${name}, a final one`, MODULE.join(end) + end);
      add(`${name}, after a long line`, `/*${'x'.repeat(100_000)}*/${MODULE.join(end)}`);
      add(`${name}, a syntax error on the last line`, `${MODULE.join(end)}${end}export const = ;`);
      for (const other of LINE_ENDS)
        if (other !== end)
          add(
            `${name} and ${LINE_ENDS.indexOf(other)}`,
            MODULE.map((line, i) => line + (i % 2 ? end : other)).join(''),
          );
    }
    add('empty', '');
    add('one line end', '\n');
    add('one long line', MODULE.join(' ').replaceAll('*/', '*/ ').repeat(1));
    add('a separator in a string', "import { b } from './x.mjs'; b('\u2028'); b('\u2029');\nb();");
    add(
      'surrogates',
      "import { b } from './x.mjs'; b('\ud83d\ude00\ud800');\r\nb('\udc00');\nb();",
    );
    add('replacement characters', "import { b } from './x.mjs'; b('\ufffd');\r\nb();");
    expect(outcomes).toMatchSnapshot();
  });

  it.each(LINE_ENDS.map((end, i) => [i, end] as const))(
    'pnpm’s worker.js, its lines ended by terminator %i',
    (_, end) => {
      const source = readFileSync(new URL('worker.js', PNPM), 'utf8');
      expect(hash(outcome(source.replaceAll('\n', end)))).toMatchSnapshot();
    },
  );

  it('pnpm.mjs', () => {
    expect(hash(outcome(readFileSync(new URL('pnpm.mjs', PNPM), 'utf8')))).toMatchSnapshot();
  });
});
