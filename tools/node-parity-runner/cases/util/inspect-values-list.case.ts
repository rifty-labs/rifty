import type { ParityCase } from '../../src/types.ts';

/**
 * The values programs log most (the list ADR-0663 was measured on), each printed six ways. Stack frames
 * are folded: their paths are the host's. Values only V8 can read: compat process.md `util.inspect`.
 */
const VALUES = [
  '({name:"rifty",version:"1.2.3",description:"a rather long description",main:"index.js",private:true})',
  'Array.from({length:30},(_, i)=>i)',
  'Array.from({length:120},(_, i)=>i)',
  '["alpha","beta","gamma","delta","epsilon","zeta","eta","theta"]',
  '({f(){}, g: class {}, h: Symbol("s"), u: undefined, n: null, z: -0})',
  '[new Error("in")]',
  '({a:1,b:{c:[1,{d:2}]}})',
  '({a:{b:{c:{d:{e:1}}}}})',
  '[[[[[1]]]]]',
  'class P { constructor(){ this.x = 1 } }; ({ p: { q: { r: new P() } } })',
  '({list:[{id:1,tags:["a","b"]},{id:2,tags:[]}],total:2})',
  '({s:"x".repeat(200)})',
  'class E extends Error {}; new E("m")',
  'class E extends Error { constructor(m){ super(m); this.name = "Mine"; this.code = "X" } }; new E("m")',
  'const e = new Error("m", {cause: new RangeError("c")}); e',
  'new Error("m", {cause: "why"})',
  'new AggregateError([new Error("a")], "g")',
  'const e = new Error("m"); e.extra = {a:1}; e',
  'const e = new Error("m"); e.stack = ""; e',
  'const e = new Error("m"); e.stack = "mine"; e',
  'const e = new Error("m"); delete e.stack; e',
  'Object.assign(Object.create(Error.prototype),{message:"z"})',
  '() => 1',
  'async function g(){} g',
  'class K {}; K',
  'Object.assign(()=>1,{x:2})',
  'Object.assign(function f(){}, {a:1})',
  '({"a-b":1,"":2,3:4})',
  '({[Symbol("q")]:1})',
  'Object.create(null)',
  'class L extends Array {}; L.from([1])',
  'class T { get [Symbol.toStringTag]() { return "Tag" } }; new T()',
  'function* g(){} g()',
  'Math',
  'JSON',
  'new Intl.NumberFormat("en")',
  'new Uint8Array([1,2])',
  'new ArrayBuffer(2)',
  'new DataView(new ArrayBuffer(1))',
  'Buffer.from("hi")',
  'new Number(1)',
  'new String("a")',
  'new URL("http://a.b/c?d=1")',
  'new URLSearchParams("a=1")',
  'const {proxy,revoke}=Proxy.revocable([],{}); revoke(); proxy',
  '[1,2]',
  '(function f(){})',
  '/a/g',
  'new Error("m")',
  'new Proxy({a:1},{})',
  '10n',
  '({a:1n,b:[true]})',
  '"x".repeat(200)',
  '(function(){ return arguments })(1,2)',
  'new Map([["a",{b:1}],[{k:1},[1,2]]])',
  'new Set([1,"a",{b:1}])',
  'new Date(0)',
  'new Date(NaN)',
  '[1,,3]',
  'Object.assign([1,2],{x:1})',
  '"it\'s"',
  '"a\\nb"',
  'undefined',
  'null',
  '-0',
  'Symbol("s")',
  '({ get a(){return 1}, set b(v){} })',
  'const o = {n:1}; o.self = o; o',
  'new (class Foo { constructor(){ this.a = 1 } })()',
  'Object.create({inherited:1})',
  'new Array(200).fill("ab")',
  '({ [require("node:util").inspect.custom]: () => "hooked" })',
  '({ toString(){ return "mine" } })',
  'new Boolean(false)',
  'Object(Symbol("b"))',
  'Object(3n)',
  'new Float64Array([1.5,-0])',
  'new SharedArrayBuffer(2)',
  '({level:"info",time:1700000000000,msg:"request completed",req:{method:"GET",url:"/api/v1/users?page=2"},res:{statusCode:200}})',
  '[{id:1,name:"Ann",roles:["admin","dev"]},{id:2,name:"Bob",roles:[]}]',
  '"日本語"',
  '["日本","語"]',
  'new TypeError("t")',
  'Object.freeze({a:1})',
];

const c: ParityCase = {
  code: `
    const util = require('node:util');
    const fold = (text) => text.replace(/(\\n +at [^\\n]*)+/g, '\\n    at …');
    const ways = {
      log: (v) => util.format(v),
      nested: (v) => util.format({ v }),
      shallow: (v) => util.inspect(v, { depth: 0 }),
      s: (v) => util.format('%s', v),
      o: (v) => util.format('%o', v),
      j: (v) => util.format('%j', v),
    };
    // One frame: how many follow, and which repeat in a cause, is the host's.
    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 1;
    const values = ${JSON.stringify(VALUES)};
    for (const source of values) {
      for (const way of Object.keys(ways)) {
        let text;
        try {
          text = fold(ways[way](new Function('require', 'return eval(' + JSON.stringify(source) + ')')(require)));
        } catch (error) {
          text = 'threw ' + error.name + ': ' + error.message.split('\\n')[0];
        }
        console.log(source, way + ':', text);
      }
    }
    Error.stackTraceLimit = stackTraceLimit;
    // The console itself, not only its formatter.
    console.log({ list: values.slice(0, 3) }, '%s', 1);
  `,
};

export default c;
