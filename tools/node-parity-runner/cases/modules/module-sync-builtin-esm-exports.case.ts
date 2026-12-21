import type { ParityCase } from '../../src/types.ts';

// `syncBuiltinESMExports()` refreshes a builtin's existing named exports from its object.
const c: ParityCase = {
  kind: 'esm',
  code: `
    import fs, { readFileSync } from 'node:fs';
    import * as ns from 'node:fs';
    import Module, { syncBuiltinESMExports, createRequire, Module as Named } from 'node:module';
    const original = fs.readFileSync;
    function patched() {}
    fs.readFileSync = patched;
    fs.addedName = 1;
    const before = [readFileSync === original, ns.readFileSync === original];
    syncBuiltinESMExports();
    const after = [readFileSync === patched, ns.readFileSync === patched, 'addedName' in ns];
    delete fs.readFileSync;
    syncBuiltinESMExports();
    const deleted = [readFileSync, ns.readFileSync];
    Object.defineProperty(fs, 'readFileSync', { get() { throw new Error('getter'); }, configurable: true, enumerable: true });
    let threw = 'no throw';
    try { syncBuiltinESMExports(); } catch (e) { threw = e.message; }
    Object.defineProperty(fs, 'readFileSync', { value: original, writable: true, configurable: true, enumerable: true });
    delete fs.addedName;
    syncBuiltinESMExports();
    const restored = (await import('node:fs')).readFileSync === original && readFileSync === original;
    const esm = [typeof Module, Module === Named, createRequire === Module.createRequire, syncBuiltinESMExports === Module.syncBuiltinESMExports];
    console.log(JSON.stringify({ before, after, deleted: deleted.map(String), threw, restored, esm }));
  `,
};

export default c;
