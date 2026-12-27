import type { ParityCase } from '../../src/types.ts';

/** The first use of each comes after the program replaced built-ins: what it needs is read before that. */
export default {
  patchesSharedRealm: true,
  code: `
    const fs = require('node:fs');
    const v8 = require('node:v8');
    const zlib = require('node:zlib');
    fs.mkdirSync('from');
    fs.writeFileSync('from/a.txt', 'a');
    const { defineProperty } = Object;
    const iterator = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
    const { decode } = TextDecoder.prototype;
    const fail = (name) => () => { throw Error(name); };
    function first(what, run, read) {
      let result;
      try {
        run();
      } catch (error) {
        result = error;
      } finally {
        Object.defineProperty = defineProperty;
        Object.defineProperty(Array.prototype, Symbol.iterator, iterator);
        TextDecoder.prototype.decode = decode;
      }
      console.log(what, result === undefined ? read() : result.message);
    }
    const replaceObject = () => {
      TextDecoder.prototype.decode = fail('decode');
      Object.defineProperty = fail('defineProperty');
    };
    const replaceAll = () => {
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
    first('v8', () => {
      replaceObject();
      bytes = v8.serialize(7);
    }, () => bytes.toString('hex'));
  `,
} satisfies ParityCase;
