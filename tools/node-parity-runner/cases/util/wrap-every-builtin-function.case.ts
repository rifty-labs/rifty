/** Packages wrap Node's functions at load: `promisify`, `callbackify` and `deprecate` take each one. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  patchesSharedRealm: true,
  stdin: [],
  code: `
    const util = require('node:util');
    const { builtinModules } = require('node:module');
    const refused = [];
    let wrapped = 0;
    for (const id of builtinModules.filter((name) => !/^_|^node:test|trace_events|inspector|wasi/.test(name))) {
      let builtin;
      try { builtin = require(id); } catch (e) { refused.push(id + ' ' + e.message); continue; }
      for (const name of Object.keys(builtin)) {
        let fn;
        try { fn = builtin[name]; } catch { continue; }
        if (typeof fn !== 'function') continue;
        for (const wrap of ['promisify', 'callbackify', 'deprecate'])
          try { typeof util[wrap](fn, 'old') === 'function' && (wrapped += 1); } catch (e) { refused.push([wrap, id, name, e.message].join(' ')); }
      }
    }
    console.log(wrapped > 1000, refused.join('\\n'));
  `,
};

export default c;
