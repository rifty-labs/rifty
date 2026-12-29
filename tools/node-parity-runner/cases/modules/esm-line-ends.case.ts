import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';

/**
 * A module whose lines end in LF, CRLF, CR, U+2028 or U+2029, or each in turn: the values it makes and
 * the places its errors name, with a BOM, a hashbang, a byte that is no UTF-8, a surrogate's bytes, a
 * long first line, with and without a last line end. An empty module; one of a line end.
 */
// A process of its own: the module files' bytes are written by the program that imports them.
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  cwd: '/project',
  setup: {
    files: {
      'project/package.json': '{}',
      'project/main.cjs': String.raw`
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const lines = [
  'import {',
  '  sep,',
  '} from "node:path"; export const first = new Error("first");',
  'export default function made() { return new Error(sep); }',
  'const own = 1; export { own as "a name" }; export const second = new Error(sep, { cause: sep });',
  '',
  'export const text = ${'`'}a',
  'b' + '$' + '{sep}${'`'}, url = import.meta.url.length, third = new Error("third");',
  'export * from "node:events"; export const call = () => made(sep), last = new Error("last");',
];
const ends = { LF: ['\n'], CRLF: ['\r\n'], CR: ['\r'], LS: ['\u2028'], PS: ['\u2029'],
  mixed: ['\n', '\r', '\r\n', '\u2028', '\u2029', '\r', '\n'] };
const place = (error) => error.stack.split('\n').filter((line) => line.includes('/m-') || line.includes('\\m-'))
  .slice(0, 2).map((line) => line.match(/:(\d+:\d+)\)?$/)?.[1]).join();
let count = 0;
async function load(name, bytes) {
  const file = join(__dirname, 'm-' + String(count++).padStart(3, '0') + '.mjs');
  writeFileSync(file, bytes);
  try {
    const m = await import(pathToFileURL(file));
    console.log(name, JSON.stringify([m.text, m.url - pathToFileURL(file).href.length, m['a name'],
      Object.keys(m).length]), place(m.first ?? new Error('')), place(m.default?.() ?? new Error('')));
    if (m.first) console.log(name, [m.second, m.third, m.last, m.call()].map(place).join(' '));
  } catch (error) {
    console.log(name, error.message);
  }
}
(async () => {
  for (const [name, by] of Object.entries(ends)) {
    const text = lines.map((line, i) => line + (i < lines.length - 1 ? by[i % by.length] : '')).join('');
    const utf8 = Buffer.from(text);
    await load(name, utf8);
    await load(name + ', a last line end', Buffer.concat([utf8, Buffer.from(by[0])]));
    await load(name + ', a BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]));
    await load(name + ', a hashbang', Buffer.concat([Buffer.from('#!/usr/bin/env node' + by[0]), utf8]));
    await load(name + ', no UTF-8', Buffer.concat([Buffer.from('/*'), Buffer.from([0x80, 0xed, 0xa0, 0x80, 0xc0]), Buffer.from('*/'), utf8]));
    await load(name + ', a long line', Buffer.concat([Buffer.from('/*' + 'é'.repeat(70000) + '*/'), utf8]));
  }
  await load('empty', '');
  await load('one line end', '\n');
})();
`,
    },
  },
  code: `${RUN_NODE}run(['main.cjs']);`,
} satisfies ParityCase;
