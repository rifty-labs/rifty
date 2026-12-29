import type { ParityCase } from '../../src/types.ts';

/** The first use of each comes after the program replaced built-ins: what it needs is read before that. */
export default {
  patchesSharedRealm: true,
  code: `
    const fs = require('node:fs');
    const zlib = require('node:zlib');
    fs.mkdirSync('from');
    fs.writeFileSync('from/a.txt', 'a');
    const { defineProperty } = Object;
    const iterator = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
    const { decode } = TextDecoder.prototype;
    const { startsWith } = String.prototype;
    const { URL } = globalThis;
    const fail = (name) => () => { throw Error(name); };
    const taken = [];
    function first(what, run, read) {
      let result;
      try {
        run();
      } catch (error) {
        result = error;
      } finally {
        for (let i = 0; i < taken.length; i++) taken[i][0][taken[i][1]] = taken[i][2];
        taken.length = 0;
        Object.defineProperty = defineProperty;
        Object.defineProperty(Array.prototype, Symbol.iterator, iterator);
        TextDecoder.prototype.decode = decode;
        String.prototype.startsWith = startsWith;
        globalThis.URL = URL;
      }
      console.log(what, result === undefined ? read() : result.message);
    }
    const replaceObject = () => {
      TextDecoder.prototype.decode = fail('decode');
      globalThis.URL = { createObjectURL() {} }; // a test's stub
      Object.defineProperty = fail('defineProperty');
    };
    const replaceAll = () => {
      String.prototype.startsWith = fail('startsWith');
      Object.defineProperty(Array.prototype, Symbol.iterator, { value: fail('iterator') });
      replaceObject();
    };
    let bytes;
    first('brotli', () => {
      replaceAll();
      bytes = zlib.brotliDecompressSync(zlib.brotliCompressSync('hello'));
    }, () => bytes.toString());
    first('gzip', () => {
      replaceAll();
      bytes = zlib.gunzipSync(zlib.gzipSync('hello'));
    }, () => bytes.toString());
    first('cp', () => {
      replaceObject();
      fs.cpSync('from', 'to', { recursive: true });
    }, () => fs.readFileSync('to/a.txt', 'utf8'));
    const { parseArgs } = require('node:util');
    const { createHistogram } = require('node:perf_hooks');
    // These two take none of the built-ins replaced here, read or called (a histogram calls Math, ADR-0640).
    const replaceMore = () => {
      replaceAll();
      const owners = { Object, Reflect, String: String.prototype, Array: Array.prototype };
      const names = {
        Object: ['assign', 'create', 'entries', 'freeze', 'fromEntries', 'keys', 'getPrototypeOf', 'setPrototypeOf', 'defineProperties', 'getOwnPropertyDescriptors'],
        Reflect: ['apply', 'construct', 'get'],
        String: ['split', 'replace', 'replaceAll'],
        Array: ['map', 'splice', 'includes', 'join', 'filter'],
      };
      for (const owner in names) {
        for (let i = 0; i < names[owner].length; i++) {
          const name = names[owner][i];
          taken[taken.length] = [owners[owner], name, owners[owner][name]];
          owners[owner][name] = fail(name);
        }
      }
      for (let i = 0, all = ['Symbol', 'Map', 'Set', 'Proxy']; i < all.length; i++) {
        taken[taken.length] = [globalThis, all[i], globalThis[all[i]]];
        globalThis[all[i]] = fail(all[i]);
      }
    };
    let parsed;
    first('parseArgs', () => {
      replaceMore();
      parsed = parseArgs({ args: ['-p1', '--port=2'], options: { port: { type: 'string', short: 'p' } } });
    }, () => JSON.stringify(parsed));
    let histogram;
    first('createHistogram', () => {
      replaceMore();
      histogram = createHistogram();
      histogram.record(5);
    }, () => histogram.max);
    // The global process is the runner's own.
    const { allowedNodeEnvironmentFlags: allowed } = require('node:process');
    let flags;
    first('allowedNodeEnvironmentFlags', () => {
      replaceMore();
      flags = allowed.size;
    }, () => flags);
    const legacy = require('node:url');
    let href;
    first('url.parse', () => {
      replaceObject();
      const names = ['getOwnPropertyDescriptors', 'entries', 'keys', 'create'];
      for (let i = 0; i < names.length; i++) {
        taken[i] = [Object, names[i], Object[names[i]]];
        Object[names[i]] = fail(names[i]);
      }
      taken[4] = [globalThis, 'XMLHttpRequest', globalThis.XMLHttpRequest];
      taken[5] = [Array.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]];
      Array.prototype[Symbol.iterator] = fail('iterator');
      globalThis.XMLHttpRequest = fail('XMLHttpRequest');
      href = legacy.format(legacy.parse('http://a.b:1/c?d=e#f'));
    }, () => href);
    // Last: a program's replacements stay, as its comparisons run under them in Node too.
    const util = require('node:util');
    const assert = require('node:assert');
    const pairs = [
      [{ a: 1 }, { a: 2 }],
      [{ a: [NaN, -0] }, { a: [NaN, 0] }],
      [[1, , 2], [1, undefined, 2]],
      [new Date(1), new Date(2)],
      [new Uint8Array([1]), new Uint8Array([2])],
      [new Uint8Array([1]), new Uint8Array([1])],
      [new Map([[1, 2]]), new Map([[1, 2]])],
      [new Map([[{ a: 1 }, 2]]), new Map([[{ a: 1 }, 2]])],
      [new Set([{ a: 1 }]), new Set([{ a: 1 }])],
      [{ __proto__: null }, {}],
    ];
    const lie = () => { throw Error('replaced'); };
    Map.prototype.get = lie;
    Map.prototype.has = lie;
    Set.prototype.has = lie;
    Object.is = () => true;
    Object.keys = () => [];
    Object.getPrototypeOf = lie;
    Object.prototype.hasOwnProperty = lie;
    ArrayBuffer.isView = () => false;
    Date.prototype.getTime = () => 0;
    function compareAll(said) {
      for (let i = 0; i < pairs.length; i++) {
        for (let j = 0; j < 2; j++) {
          const compare = j === 0 ? util.isDeepStrictEqual : assert.deepEqual;
          try {
            said[said.length] = i + ' ' + compare(pairs[i][0], pairs[i][1]);
          } catch (error) {
            said[said.length] = i + ' ' + (error.code ?? error.message);
          }
        }
      }
    }
    let deep = [];
    first('deep, all replaced', () => {
      replaceAll();
      compareAll(deep);
    }, () => deep.join('; '));
    deep = [];
    compareAll(deep);
    console.log('deep, methods replaced', deep.join('; '));
  `,
} satisfies ParityCase;
