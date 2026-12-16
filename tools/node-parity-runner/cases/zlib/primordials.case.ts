export default {
  patchesSharedRealm: true,
  code: `
    function probe(target, key, run) {
      const desc = Object.getOwnPropertyDescriptor(target, key);
      let result;
      try {
        const fail = () => { throw Error(String(key)); };
        Object.defineProperty(target, key, desc.get ? {get:fail, configurable:true} : {value:fail});
        result = run();
      } catch (e) { result = e.message; }
      finally { Object.defineProperty(target, key, desc); }
      console.log(result);
    }
    probe(String.prototype, 'toUpperCase', () => typeof require('zlib').gzipSync);
    const z = require('zlib');
    const round = () => z.gunzipSync(z.gzipSync('hello')).toString();
    probe(Array.prototype, Symbol.iterator, round);
    probe(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength', () => z.crc32(new Uint8Array([1,2,3])));
    probe(ArrayBuffer.prototype, 'byteLength', round);
    const x = new Uint8Array([1,2,3]);
    Object.defineProperty(x.buffer,'byteLength',{value:0});
    z.gzip(x,(e,r)=>console.log(e?.code??r.length));
  `,
};
