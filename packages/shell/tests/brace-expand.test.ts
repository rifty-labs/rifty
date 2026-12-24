/** Words with braces beside what live bash 5.3 made of them; `'…'` is quoted, empty words left out. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { expandBraces } from '../src/brace-expand.ts';
import type { Part, Word } from '../src/script-tree.ts';

const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/braces/bash-5.json', import.meta.url), 'utf8'),
) as Readonly<Record<string, string>>;

const wordOf = (raw: string): Word => ({
  raw,
  at: 0,
  parts: [...raw.matchAll(/'([^']*)'|[^']+/g)].map(
    ([text, quoted]): Part => ({
      kind: 'literal',
      text: quoted ?? text,
      quoted: quoted !== undefined,
    }),
  ),
});
const textOf = ({ parts }: Word) =>
  parts.map((part) => (part.kind === 'literal' ? part.text : '')).join('');
const expanded = (raw: string) => expandBraces(wordOf(raw)).map(textOf);

it.each(Object.entries(recorded))('%s', (raw, gives) => {
  expect(
    expanded(raw)
      .filter((word) => word !== '')
      .join(' '),
  ).toBe(gives);
});

it('keeps empty words', () => {
  expect(expanded('{x,,y}')).toEqual(['x', '', 'y']);
});

it.each(['{', '{a,', '{a..}', '{a,b'])('5000 times %s is text', (piece) => {
  const raw = piece.repeat(5000);
  expect(expanded(raw)).toEqual([raw]);
});
