import { describe, expect, it } from 'vitest';
import { assertNoLoadTimeHostReads, loadTimeHostReads } from './load-time-reads.mjs';

describe('load-time host reads of a chunk evaluated on either side of the switch', () => {
  it.each([
    ['a capture through globalThis', 'const{setTimeout:a}=globalThis;export{a}', ['globalThis']],
    [
      'a bare capture',
      'var a=setTimeout,b=clearTimeout;export{a,b}',
      ['setTimeout', 'clearTimeout'],
    ],
    ['a replaced class extended', 'class A extends ReadableStream{}export{A}', ['ReadableStream']],
    ['a static field', 'class B{static t=performance.now()}export{B}', ['performance']],
    ['a static block', 'class C{static{queueMicrotask(()=>{})}}export{C}', ['queueMicrotask']],
    ['a typeof probe', 'var d=typeof process<"u";export{d}', ['process']],
    ['a shorthand key', 'var e={fetch};export{e}', ['fetch']],
    ['a computed member name', 'var f={[Buffer.name]:1};export{f}', ['Buffer']],
  ])('refuses %s', (_, code, reads) => {
    expect(loadTimeHostReads(code)).toEqual(reads);
  });

  it('admits what runs when called, keys, ECMAScript globals and what the install leaves', () => {
    const code = [
      'import{x as setTimeout2}from"./chunk.js";var a={};',
      'function f(){return setTimeout(fetch,0)}',
      'var g=()=>new ReadableStream,h={setTimeout:1,get fetch(){return fetch}};',
      'class D extends Error{t=performance.now();m(){return process}}',
      'var i=new TextDecoder("utf-8",{fatal:!0}),j=new TextEncoder,k=Object.freeze(new Map),l=a.Buffer;',
      'export{f,g,h,D,i,j,k,l,setTimeout2}',
    ].join('');
    expect(loadTimeHostReads(code)).toEqual([]);
  });

  it('fails the packed report on any read, and on a report that measured none', () => {
    const code: Record<string, string> = { '/a.js': 'export{}', '/b.js': 'var b=fetch;export{b}' };
    const read = (path: string) => code[path] ?? '';
    const report = (eitherSide?: string[]) => ({ rows: [{ name: 'toolchain', eitherSide }] });
    expect(assertNoLoadTimeHostReads(report(['/a.js']), read)).toBe(1);
    expect(() => assertNoLoadTimeHostReads(report(['/a.js', '/b.js']), read)).toThrow(
      '/b.js reads fetch at load',
    );
    expect(() => assertNoLoadTimeHostReads(report(), read)).toThrow('no chunk asked for');
  });
});
