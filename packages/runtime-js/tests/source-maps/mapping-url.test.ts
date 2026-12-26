/** `magicComment` against V8's own reading, which Node hands out for a script (`vm.Script`). */
import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { magicComment } from '../../src/source-maps/mapping-url.ts';

const LINK = '//# source' + 'MappingURL=';
const VALUES = [
  'a',
  "a'b",
  '"a"',
  '`a`',
  'a b',
  ' a ',
  '',
  ' ',
  'a\u00a0',
  'a\r',
  '\ra',
  'a\u2028x',
  'a*/',
  'é',
];
const HEADS = [
  '//# ',
  '//@ ',
  '//#  ',
  '//#\t',
  '// # ',
  '///# ',
  '//#\u00a0',
  '<!--# ',
  '0; //# ',
  '/**/ //# ',
];
const TAILS = [
  '',
  LINK,
  `${LINK}b c`,
  `${LINK}b`,
  `${LINK}b\r\n0`,
  `//# source${''}MappingURL =b`,
  '`',
  '0;',
  'function f() { new.target; }',
];
const AROUND = [
  ['const x = `', '`;'],
  ['const x = "\\', '";'],
  ['/*', '*/'],
  ['0;', '// `'],
] as const;

const texts = [
  ...VALUES.map((value) => `0;\n${LINK}${value}`),
  ...HEADS.map((head) => `0;\n${head}source${''}MappingURL=a`),
  ...TAILS.map((tail) => `0;\n${LINK}a\n${tail}`),
  ...AROUND.flatMap(([open, close]) => [
    `${open}\n${LINK}a\n${close}`,
    `${open}\n${LINK}a${close}`,
  ]),
];

it.each(texts)('%j', (text) => {
  let script: Script;
  try {
    script = new Script(text);
  } catch {
    return; // Never loaded.
  }
  expect(magicComment(text, 'sourceMappingURL', 'commonjs')).toBe(script.sourceMapURL);
});
