/**
 * `primordials-only.mjs` (PR #482 review round 2, S2/S3): the listed files pass, and each refused
 * form is refused (a fixture with one of each; its captures allowed only where listed).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CAPTURE_ROOT, FILES, check, importClosure } from './primordials-only.mjs';

describe('primordials-only', () => {
  it('the files on the paths node:events reaches read no intrinsic past load', () => {
    expect(check()).toEqual([]);
  });

  // PR #632: from the core's `_write` to the host, every line is checked — the set is derived, not listed.
  it('the isolate stdio sink: every file stdio-streams.ts reaches by value import is checked', () => {
    const reached = importClosure('packages/isolate-guest/src/guest/stdio-streams.ts');
    expect(reached).toContain('packages/isolate-guest/src/guest/text-codec.ts');
    expect(reached.filter((f) => f !== CAPTURE_ROOT && !(f in FILES))).toEqual([]);
  });

  // Sandbox end-state capture: capture.ts AND describe-tree.ts + every file either reaches by value import is checked.
  it('sandbox end-state capture: every file capture.ts and describe-tree.ts reach by value import is checked', () => {
    const captureReached = importClosure('packages/isolate-guest/src/guest/capture.ts');
    expect(captureReached).toContain('packages/isolate-guest/src/snapshot-encode.ts');
    expect(captureReached).toContain('packages/isolate-guest/src/template-layer-encode.ts');
    expect(captureReached.filter((f) => f !== CAPTURE_ROOT && !(f in FILES))).toEqual([]);

    const treeReached = importClosure('packages/vfs/src/describe-tree.ts');
    expect(treeReached).toContain('packages/vfs/src/vfs-nodes.ts');
    expect(treeReached).toContain('packages/vfs/src/stat-metadata.ts');
    expect(treeReached.filter((f) => f !== CAPTURE_ROOT && !(f in FILES))).toEqual([]);
  });

  const dir = mkdtempSync(join(tmpdir(), 'primordials-only-'));
  it('the walk follows a binding to its declaring file, side-effect imports, not types', () => {
    const files: Record<string, string> = {
      'a.ts':
        "import { x } from './barrel.ts';\nimport type { T } from './t.ts';\nimport './side.ts';\nexport const a: T = x;",
      'barrel.ts': "export { x } from './c.ts';",
      'c.ts': "import { y } from './d.ts';\nexport const x = y;",
      'd.ts': 'export const y = 1;',
      't.ts': 'export type T = number;',
      'side.ts': 'export {};',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    expect(importClosure('a.ts', dir, 'none')).toEqual(['a.ts', 'c.ts', 'd.ts', 'side.ts']);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('refuses each form, and allows only the listed captures', () => {
    writeFileSync(
      join(dir, 'probe.ts'),
      [
        'const captured = Object.keys;',
        'const notListed = Array.isArray;',
        'interface Own { m(): number }',
        'export function f(s: string, m: Map<string, number>, o: object, own: Own, xs: number[], u: Uint8Array, i: WebAssembly.Instance) {',
        "  s.startsWith('a');",
        "  m.get('a');",
        '  Object.hasOwn(o, "a");',
        '  new Map();',
        '  globalThis;',
        '  own.m();',
        '  o instanceof Object;',
        '  m.size;',
        '  `${o}`;',
        '  `${s}`;',
        "  'x' + o;",
        '  [...xs];',
        '  for (const x of xs) x;',
        '  const [a] = xs;',
        '  u.length + xs.length + s.length;',
        '  i.exports;',
        '  return [captured, notListed, a];',
        '}',
      ].join('\n'),
    );
    const found = check({ 'probe.ts': ['captured'] }, dir).map((v) => v.replace(/^probe\.ts:/, ''));
    expect(found).toEqual([
      '2:19 global builtin read: Array',
      '5:3 method through a prototype: s.startsWith',
      '6:3 method through a prototype: m.get',
      '7:3 method through a prototype: Object.hasOwn',
      '7:3 global builtin read: Object',
      '8:7 global builtin read: Map',
      '9:3 global builtin read: globalThis',
      '11:3 instanceof reads Symbol.hasInstance',
      '11:16 global builtin read: Object',
      '12:3 prototype accessor read: m.size',
      '13:6 template substitution of a non-primitive: o',
      "15:3 + of a non-primitive: 'x' + o",
      '16:4 spread reads the live array iterator',
      '17:3 for…of reads the live iterator',
      '18:9 array destructuring reads the live iterator',
      '19:3 prototype accessor read: u.length',
      '20:3 prototype accessor read: i.exports',
    ]);
  });

  it('refuses species-sensitive methods, String.prototype.split, and Object.prototype.isPrototypeOf even inside CAPTURES, while allowing String.prototype.slice', () => {
    writeFileSync(
      join(dir, 'species.ts'),
      [
        'function capture() {',
        '  const okStrSlice = String.prototype.slice;',
        '  const badSubarray = Uint8Array.prototype.subarray;',
        '  const badArrSlice = Array.prototype.slice;',
        '  const badAbSlice = ArrayBuffer.prototype.slice;',
        '  const badStrSplit = String.prototype.split;',
        '  const badIsProto = Object.prototype.isPrototypeOf;',
        '  return { okStrSlice, badSubarray, badArrSlice, badAbSlice, badStrSplit, badIsProto };',
        '}',
        'export const P = capture();',
      ].join('\n'),
    );
    const found = check({ 'species.ts': ['capture', 'P'] }, dir).map((v) =>
      v.replace(/^species\.ts:/, ''),
    );
    expect(found).toEqual([
      '3:23 species-sensitive method reads constructor / Symbol.species: Uint8Array.prototype.subarray',
      '4:23 species-sensitive method reads constructor / Symbol.species: Array.prototype.slice',
      '5:22 species-sensitive method reads constructor / Symbol.species: ArrayBuffer.prototype.slice',
      '6:23 String.prototype.split dispatches [Symbol.split]: String.prototype.split',
      '7:22 isPrototypeOf walks the prototype chain into guest Proxies: Object.prototype.isPrototypeOf',
    ]);
  });
});
