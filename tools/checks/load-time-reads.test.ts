import { describe, expect, it } from 'vitest';
import {
  assertNoLoadTimeHostReads,
  loadTimeHostReads,
  loadTimeHostReadsOf,
} from './load-time-reads.mjs';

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
    ['a computed method name', 'var f={[fetch.name](){}};export{f}', ['fetch']],
    ['the replaced Proxy', 'var P=Proxy;export{P}', ['Proxy']],
    ['an IIFE', 'var t=(()=>setTimeout)();export{t}', ['setTimeout']],
    [
      'a local function called',
      'function c(){return setTimeout}var t=c();export{t}',
      ['setTimeout'],
    ],
    ['a .call', 'var t=function(){return setInterval}.call(null);export{t}', ['setInterval']],
    [
      'a CommonJS module required at load',
      'var r=(f,m)=>()=>(m||f((m={exports:{}}).exports,m),m.exports);var q=r((e,m)=>{m.exports=typeof process});var t=q();export{t}',
      ['process'],
    ],
    [
      'an ES module wrapper',
      'var w=(o,r)=>()=>(o&&(r=(0,o[Object.keys(o)[0]])(o=0)),r);var i=w({"x.js"(){y=performance}});var y;export{i}',
      ['performance'],
    ],
    [
      'a function handed to a load-time call in an object',
      'var o={};Object.defineProperty(o,"t",{get:function(){return fetch}});export{o}',
      ['fetch'],
    ],
    ['an .apply', 'var t=function(){return setInterval}.apply(null);export{t}', ['setInterval']],
    ['a local function constructed', 'function F(){this.t=fetch}var f=new F;export{f}', ['fetch']],
    [
      'a local function expression called',
      'var c=(function(){return setTimeout});var t=c();export{t}',
      ['setTimeout'],
    ],
    [
      'a constructor of a class constructed',
      'class C{constructor(){this.t=setTimeout}}var c=new C;export{c}',
      ['setTimeout'],
    ],
    [
      'an instance field of a class constructed',
      'class C{t=performance}var c=new C;export{c}',
      ['performance'],
    ],
    ['a computed class member name', 'class A{[fetch.name](){}}export{A}', ['fetch']],
    ['a callback by name', 'function c(){return fetch}var r=[0].map(c);export{r}', ['fetch']],
    ['a shorthand handed to a call', 'var o=Object.freeze({fetch});export{o}', ['fetch']],
    [
      'a parameter default of a function called',
      'function c({f=fetch}={}){return f}var r=c();export{r}',
      ['fetch'],
    ],
    [
      'a global read where a local elsewhere has its name',
      'var t=fetch;function g(fetch){return fetch}export{t,g}',
      ['fetch'],
    ],
  ])('refuses %s', (_, code, reads) => {
    expect(loadTimeHostReads(code)).toEqual(reads);
  });

  it('admits what runs when called, keys, locals, ECMAScript globals and what the install leaves', () => {
    const code = [
      'import{x as setTimeout2}from"./chunk.js";var a={};',
      'function f(){return setTimeout(fetch,0)}',
      'var g=()=>new ReadableStream,h={setTimeout:1,get fetch(){return fetch}};',
      'class D extends Error{t=performance.now();m(){return process}}',
      'var i=new TextDecoder("utf-8",{fatal:!0}),j=new TextEncoder,k=Object.freeze(new Map),l=a.Buffer;',
      'function s(fetch){return fetch}var m=s(1),n=import.meta.url,o=function(){return arguments}();',
      'function r(n){return n&&r(n-1)}var p=r(1);e:for(;;)break e;',
      'export{f,g,h,D,i,j,k,l,m,n,o,p,setTimeout2}',
    ].join('');
    expect(loadTimeHostReads(code)).toEqual([]);
  });

  it('enters a helper imported from another chunk where it is declared', () => {
    const code: Record<string, string> = {
      '/a.js': 'import{capture}from"./b.js";export const timer=capture();',
      '/b.js': 'export function capture(){return setTimeout}',
    };
    const reads = loadTimeHostReadsOf(['/a.js'], (path: string) => code[path]);
    expect([...reads]).toEqual([['/b.js', ['setTimeout']]]);
  });

  it('fails the packed report on any read, and on a report that measured none', () => {
    const code: Record<string, string> = { '/a.js': 'export{}', '/b.js': 'var b=fetch;export{b}' };
    const read = (path: string) => code[path];
    const report = (eitherSide?: string[]) => ({ rows: [{ name: 'toolchain', eitherSide }] });
    expect(assertNoLoadTimeHostReads(report(['/a.js']), read)).toBe(1);
    expect(() => assertNoLoadTimeHostReads(report(['/a.js', '/b.js']), read)).toThrow(
      '/b.js reads fetch at load',
    );
    expect(() => assertNoLoadTimeHostReads(report(), read)).toThrow('no chunk asked for');
  });
});
