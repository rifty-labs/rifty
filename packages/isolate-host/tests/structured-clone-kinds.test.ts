/**
 * Differential parity against live Node v24.16.0 for `structured-clone/kinds.ts` fast paths:
 * `ArrayBuffer.isView` gate, `Object.prototype.toString` non-throwing path when `Symbol.toStringTag`
 * is absent, `tagHint` fast path, `Error.stackTraceLimit` suppression, Proxy trap non-invocation,
 * `Reflect.construct` / cross-prototype mutation, prototype / intrinsic pollution, and untouched
 * `WebAssembly` constructors / error stacks.
 */
import { describe, expect, it } from 'vitest';
import { runCode } from '../src/index.ts';
import { nodeRun } from './support.ts';

async function expectSameAsNode(code: string): Promise<void> {
  const oracle = await nodeRun(['-e', code], { env: {} });
  expect({ stderr: oracle.stderr, status: oracle.status }).toEqual({ stderr: '', status: 0 });
  const guest = await runCode(code, { timeoutMs: 30_000 });
  expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
    stdout: oracle.stdout,
    stderr: '',
    exitCode: 0,
  });
}

// Shared helper embedded in guest/oracle programs: summarizes structuredClone(v) result or error.
const PROBE_HELPER = `
function probe(fn) {
  try {
    const out = fn();
    if (out === null || typeof out !== 'object') return { ok: true, prim: String(out) };
    const proto = Object.getPrototypeOf(out);
    const ctorName = proto && proto.constructor ? proto.constructor.name : null;
    if (out instanceof Date) return { ok: true, kind: 'Date', time: out.getTime(), ctorName };
    if (out instanceof RegExp) return { ok: true, kind: 'RegExp', src: out.source, flags: out.flags, ctorName };
    if (out instanceof Map) return { ok: true, kind: 'Map', entries: [...out.entries()], ctorName };
    if (out instanceof Set) return { ok: true, kind: 'Set', values: [...out.values()], ctorName };
    if (out instanceof ArrayBuffer) return { ok: true, kind: 'ArrayBuffer', bytes: [...new Uint8Array(out)], ctorName };
    const sabLen = typeof SharedArrayBuffer === 'function'
      ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength').get
      : null;
    if (sabLen) {
      try {
        const len = sabLen.call(out);
        return { ok: true, kind: 'SharedArrayBuffer', len, bytes: [...new Uint8Array(out)] };
      } catch {}
    }
    if (ArrayBuffer.isView(out)) {
      const bytes = [...new Uint8Array(out.buffer, out.byteOffset, out.byteLength)];
      return { ok: true, kind: 'View', ctorName, byteOffset: out.byteOffset, byteLength: out.byteLength, bytes };
    }
    if (Error.isError(out)) return { ok: true, kind: 'Error', name: out.name, message: out.message, ctorName };
    if (out instanceof Number) return { ok: true, kind: 'Number', val: out.valueOf() };
    if (out instanceof String) return { ok: true, kind: 'String', val: out.valueOf() };
    if (out instanceof Boolean) return { ok: true, kind: 'Boolean', val: out.valueOf() };
    if (out instanceof BigInt) return { ok: true, kind: 'BigInt', val: String(out.valueOf()) };
    if (Array.isArray(out)) return { ok: true, kind: 'Array', len: out.length, items: out };
    return { ok: true, kind: 'Object', ctorName, keys: Object.keys(out), vals: Object.values(out) };
  } catch (e) {
    return { ok: false, name: e && e.name, message: e && e.message };
  }
}
`;

describe('structuredClone kinds.ts fast paths match Node v24.16.0', () => {
  it('plain objects, nested trees, Object.create(null), arrays, built-ins, wrappers, views, errors, and arguments', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const ab = new Uint8Array([10, 20, 30, 40]).buffer;
      const sab = new SharedArrayBuffer(4);
      new Uint8Array(sab).set([7, 8, 9, 10]);
      class CustomError extends TypeError {}
      const results = {
        plain: probe(() => structuredClone({ a: 1, b: 'two' })),
        nested: probe(() => structuredClone({ x: { y: { z: [1, { w: true }] } } })),
        nullProto: probe(() => structuredClone(Object.assign(Object.create(null), { k: 42 }))),
        array: probe(() => structuredClone([1, 'a', null, { b: 2 }])),
        date: probe(() => structuredClone(new Date(1700000000000))),
        regexp: probe(() => structuredClone(/abc\\d+/gi)),
        regexpProto: probe(() => structuredClone(RegExp.prototype)),
        numBox: probe(() => structuredClone(new Number(3.5))),
        strBox: probe(() => structuredClone(new String('hi'))),
        boolBox: probe(() => structuredClone(new Boolean(false))),
        bigintBox: probe(() => structuredClone(Object(99n))),
        symbolBox: probe(() => structuredClone(Object(Symbol('s')))),
        map: probe(() => structuredClone(new Map([['a', 1], ['b', 2]]))),
        set: probe(() => structuredClone(new Set([1, 'two', 3]))),
        weakMap: probe(() => structuredClone(new WeakMap())),
        weakSet: probe(() => structuredClone(new WeakSet())),
        weakRef: probe(() => structuredClone(new WeakRef({}))),
        finReg: probe(() => structuredClone(new FinalizationRegistry(() => {}))),
        dispStack: probe(() => structuredClone(new DisposableStack())),
        asyncDispStack: probe(() => structuredClone(new AsyncDisposableStack())),
        ab: probe(() => structuredClone(ab)),
        sab: probe(() => structuredClone(sab)),
        dv: probe(() => structuredClone(new DataView(ab, 1, 2))),
        u8: probe(() => structuredClone(new Uint8Array(ab, 1, 2))),
        i16: probe(() => structuredClone(new Int16Array(ab, 0, 2))),
        f32: probe(() => structuredClone(new Float32Array([1.5]))),
        bi64: probe(() => structuredClone(new BigInt64Array([1n]))),
        errSub: probe(() => structuredClone(new CustomError('boom'))),
        domExc: probe(() => structuredClone(new DOMException('bad', 'SyntaxError'))),
        argsSloppy: probe(() => structuredClone((function () { return arguments; })(1, 2))),
        argsStrict: probe(() => structuredClone((function () { 'use strict'; return arguments; })(1, 2))),
        argsNullProto: probe(() => structuredClone((function () { 'use strict'; Object.setPrototypeOf(arguments, null); return arguments; })(1))),
        global: probe(() => structuredClone(globalThis)),
      };
      console.log(JSON.stringify(results));
    `);
  });

  it('Reflect.construct(..., Object) and cross-prototype mutation for every internal slot', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const ab = new Uint8Array([1, 2, 3, 4]).buffer;
      const results = {
        rcDate: probe(() => structuredClone(Reflect.construct(Date, [12345], Object))),
        rcRegExp: probe(() => structuredClone(Reflect.construct(RegExp, ['ab', 'g'], Object))),
        rcNumber: probe(() => structuredClone(Reflect.construct(Number, [7], Object))),
        rcString: probe(() => structuredClone(Reflect.construct(String, ['ok'], Object))),
        rcBoolean: probe(() => structuredClone(Reflect.construct(Boolean, [true], Object))),
        rcError: probe(() => structuredClone(Reflect.construct(TypeError, ['te'], Object))),
        rcMap: probe(() => {
          const m = Reflect.construct(Map, [], Object);
          Map.prototype.set.call(m, 'k', 1);
          return structuredClone(m);
        }),
        rcSet: probe(() => {
          const s = Reflect.construct(Set, [], Object);
          Set.prototype.add.call(s, 1);
          Set.prototype.add.call(s, 2);
          return structuredClone(s);
        }),
        rcArrayBuffer: probe(() => structuredClone(Reflect.construct(ArrayBuffer, [4], Object))),
        rcSharedArrayBuffer: probe(() => structuredClone(Reflect.construct(SharedArrayBuffer, [4], Object))),
        rcDataView: probe(() => structuredClone(Reflect.construct(DataView, [ab, 1, 2], Object))),
        rcUint8Array: probe(() => structuredClone(Reflect.construct(Uint8Array, [[9, 8]], Object))),
        rcWeakMap: probe(() => structuredClone(Reflect.construct(WeakMap, [], Object))),
        rcWeakSet: probe(() => structuredClone(Reflect.construct(WeakSet, [], Object))),
        rcWeakRef: probe(() => structuredClone(Reflect.construct(WeakRef, [{}], Object))),
        rcFinReg: probe(() => structuredClone(Reflect.construct(FinalizationRegistry, [() => {}], Object))),
        rcDisp: probe(() => structuredClone(Reflect.construct(DisposableStack, [], Object))),
        rcAsyncDisp: probe(() => structuredClone(Reflect.construct(AsyncDisposableStack, [], Object))),
        mapNullProto: probe(() => structuredClone(Object.setPrototypeOf(new Map([['x', 9]]), null))),
        mapObjProto: probe(() => structuredClone(Object.setPrototypeOf(new Map([['x', 9]]), Object.prototype))),
        mapPromiseProto: probe(() => structuredClone(Object.setPrototypeOf(new Map([['x', 9]]), Promise.prototype))),
        dateNullProto: probe(() => structuredClone(Object.setPrototypeOf(new Date(99), null))),
        dvNullProto: probe(() => structuredClone(Object.setPrototypeOf(new DataView(ab, 0, 2), null))),
        bigintNullProto: probe(() => structuredClone(Object.setPrototypeOf(Object(5n), null))),
        symbolNullProto: probe(() => structuredClone(Object.setPrototypeOf(Object(Symbol('x')), null))),
        sloppyBigIntBox: probe(() => structuredClone((function () { return this; }).call(42n))),
        sloppySymbolBox: probe(() => structuredClone((function () { return this; }).call(Symbol('y')))),
      };
      console.log(JSON.stringify(results));
    `);
  });

  it('spoofed and deleted Symbol.toStringTag across plain and native objects', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const tags = [
        'Date', 'RegExp', 'Number', 'String', 'Boolean', 'BigInt', 'Symbol',
        'Map', 'Set', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Uint8Array',
        'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry',
        'DisposableStack', 'AsyncDisposableStack', 'Arguments',
        'WebAssembly.Module', 'WebAssembly.Memory', 'WebAssembly.Table',
        'WebAssembly.Global', 'WebAssembly.Instance', 'WebAssembly.Tag', 'WebAssembly.Exception',
      ];
      const spoofedPlain = {};
      for (const tag of tags) {
        spoofedPlain[tag] = probe(() => structuredClone({ [Symbol.toStringTag]: tag, a: 1 }));
      }
      const realWithSpoof = {
        dateWithMapTag: probe(() => structuredClone(Object.defineProperty(new Date(500), Symbol.toStringTag, { value: 'Map' }))),
        reWithObjTag: probe(() => structuredClone(Object.defineProperty(/z/i, Symbol.toStringTag, { value: 'Object' }))),
        mapWithDateTag: probe(() => structuredClone(Object.defineProperty(new Map([[1, 2]]), Symbol.toStringTag, { value: 'Date' }))),
        setWithWeakTag: probe(() => structuredClone(Object.defineProperty(new Set([3]), Symbol.toStringTag, { value: 'WeakSet' }))),
        abWithObjTag: probe(() => structuredClone(Object.defineProperty(new ArrayBuffer(2), Symbol.toStringTag, { value: 'Object' }))),
        wmWithObjTag: probe(() => structuredClone(Object.defineProperty(new WeakMap(), Symbol.toStringTag, { value: 'Object' }))),
      };
      // Delete prototype Symbol.toStringTag on Map / Set / WeakMap
      delete Map.prototype[Symbol.toStringTag];
      delete Set.prototype[Symbol.toStringTag];
      delete WeakMap.prototype[Symbol.toStringTag];
      const deletedProtoTags = {
        map: probe(() => structuredClone(new Map([['a', 1]]))),
        set: probe(() => structuredClone(new Set(['b']))),
        wm: probe(() => structuredClone(new WeakMap())),
      };
      console.log(JSON.stringify({ spoofedPlain, realWithSpoof, deletedProtoTags }));
    `);
  });

  it('Proxy (direct over plain/Date/Map and on prototype chain): exact parity and zero spurious traps', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const log = [];
      const traps = (label) => ({
        get(t, k, r) { log.push(label + ':get:' + String(k)); return Reflect.get(t, k, r); },
        getOwnPropertyDescriptor(t, k) { log.push(label + ':gopd:' + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
        getPrototypeOf(t) { log.push(label + ':getProto'); return Reflect.getPrototypeOf(t); },
        has(t, k) { log.push(label + ':has:' + String(k)); return Reflect.has(t, k); },
      });
      const pPlain = new Proxy({ a: 1, get [Symbol.toStringTag]() { log.push('target-tag'); return 'X'; } }, traps('plain'));
      const pDate = new Proxy(new Date(0), traps('date'));
      const pMap = new Proxy(new Map([[1, 2]]), traps('map'));
      const pAb = new Proxy(new ArrayBuffer(4), traps('ab'));
      const pErr = new Proxy(new Error('e'), traps('err'));
      const revDirect = Proxy.revocable({ a: 1 }, traps('rev-direct'));
      revDirect.revoke();
      const revProto = Proxy.revocable({}, traps('rev-proto'));
      revProto.revoke();
      const protoRevProxy = Object.setPrototypeOf({ a: 1 }, revProto.proxy);
      const protoProxyPlain = Object.setPrototypeOf({ a: 1 }, new Proxy({}, traps('proto-plain')));
      const protoProxyMap = Object.setPrototypeOf(new Map([[1, 2]]), new Proxy({}, traps('proto-map')));
      const ownGetterTag = { a: 1, get [Symbol.toStringTag]() { log.push('own-tag-getter'); return 'Map'; } };
      const results = {
        pPlain: probe(() => structuredClone(pPlain)),
        pDate: probe(() => structuredClone(pDate)),
        pMap: probe(() => structuredClone(pMap)),
        pAb: probe(() => structuredClone(pAb)),
        pErr: probe(() => structuredClone(pErr)),
        revDirect: probe(() => structuredClone(revDirect.proxy)),
        protoRevProxy: probe(() => structuredClone(protoRevProxy)),
        protoProxyPlain: probe(() => structuredClone(protoProxyPlain)),
        protoProxyMap: probe(() => structuredClone(protoProxyMap)),
        ownGetterTag: probe(() => structuredClone(ownGetterTag)),
        log,
      };
      console.log(JSON.stringify(results));
    `);
  });

  it('prototype pollution, intrinsic replacement, and Error.stackTraceLimit preservation', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const log = [];
      // 1. Pollute Object.prototype[Symbol.toStringTag] with a getter, ArrayBuffer.isView, Object.prototype.toString
      Object.defineProperty(Object.prototype, Symbol.toStringTag, {
        configurable: true,
        get() { log.push('objProto-tag-getter'); return 'Arguments'; },
      });
      const origIsView = ArrayBuffer.isView;
      const origToString = Object.prototype.toString;
      ArrayBuffer.isView = () => { log.push('isView'); return true; };
      Object.prototype.toString = () => { log.push('toString'); return '[object Date]'; };
      const r1 = {
        plain: probe(() => structuredClone({ a: 1 })),
        date: probe(() => structuredClone(new Date(77))),
        dv: probe(() => structuredClone(new DataView(new ArrayBuffer(4)))),
        u8: probe(() => structuredClone(new Uint8Array([1, 2]))),
        map: probe(() => structuredClone(new Map([['k', 'v']]))),
      };
      ArrayBuffer.isView = () => { log.push('isView-false'); return false; };
      const r2 = {
        dv: probe(() => structuredClone(new DataView(new ArrayBuffer(4)))),
        u8: probe(() => structuredClone(new Uint8Array([3, 4]))),
      };
      delete Object.prototype[Symbol.toStringTag];
      ArrayBuffer.isView = origIsView;
      Object.prototype.toString = origToString;

      // 2. Pollute Object.prototype[Symbol.toStringTag] with a data value 'Map'
      Object.defineProperty(Object.prototype, Symbol.toStringTag, { configurable: true, value: 'Map' });
      const r3 = {
        plain: probe(() => structuredClone({ b: 2 })),
        date: probe(() => structuredClone(new Date(88))),
        re: probe(() => structuredClone(/xy/g)),
      };
      delete Object.prototype[Symbol.toStringTag];

      // 3. Error.stackTraceLimit: custom numeric value preserved
      Error.stackTraceLimit = 42;
      structuredClone({ a: { b: 1 } });
      const limitAfterNumeric = Error.stackTraceLimit;

      // 4. Error.stackTraceLimit as accessor: must never be invoked
      Object.defineProperty(Error, 'stackTraceLimit', {
        configurable: true,
        get() { log.push('limit-get'); return 10; },
        set(v) { log.push('limit-set:' + v); },
      });
      structuredClone({ a: { b: 2 } });
      delete Error.stackTraceLimit;

      // 5. Inherited setter on Function.prototype for stackTraceLimit: must never be invoked
      Object.defineProperty(Function.prototype, 'stackTraceLimit', {
        configurable: true,
        get() { log.push('fn-limit-get'); return 10; },
        set(v) { log.push('fn-limit-set:' + v); },
      });
      structuredClone({ a: { b: 3 } });
      delete Function.prototype.stackTraceLimit;

      // 6. Frozen Error constructor: must not throw
      Object.defineProperty(Error, 'stackTraceLimit', { value: 10, writable: false, configurable: true });
      const rFrozen = probe(() => structuredClone({ a: 9 }));

      console.log(JSON.stringify({ r1, r2, r3, limitAfterNumeric, rFrozen, log }));
    `);
  });

  it('WebAssembly objects before & after construction: normal, deleted/spoofed tag, Reflect.construct, async compile/instantiate, and exported Memory/Table/Global', async () => {
    // 1. Pre-construction state + non-shared Memory / Table / Global / Instance / Tag / Exception / JSTag
    // all match live Node 1:1 (DataCloneError or plain clone for prototypes).
    await expectSameAsNode(`
      ${PROBE_HELPER}
      // Minimal valid wasm module exporting memory, table, and global:
      // (module (memory (export "m") 1) (table (export "t") 1 funcref) (global (export "g") i32 (i32.const 7)))
      const exportWasm = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x04, 0x04, 0x01, 0x70, 0x00, 0x01,
        0x05, 0x03, 0x01, 0x00, 0x01,
        0x06, 0x06, 0x01, 0x7f, 0x00, 0x41, 0x07, 0x0b,
        0x07, 0x0d, 0x03,
          0x01, 0x6d, 0x02, 0x00,
          0x01, 0x74, 0x01, 0x00,
          0x01, 0x67, 0x03, 0x00,
      ]);

      // Before ANY Wasm construction: JSTag still throws DataCloneError; prototypes clone as plain objects;
      // wrapper invariants (Function#toString, prototype.constructor) match Node.
      const pre = {
        plain: probe(() => structuredClone({ a: 1 })),
        jsTag: probe(() => structuredClone(WebAssembly.JSTag)),
        tagProto: probe(() => structuredClone(WebAssembly.Tag.prototype)),
        excProto: probe(() => structuredClone(WebAssembly.Exception.prototype)),
        modProto: probe(() => structuredClone(WebAssembly.Module.prototype)),
        modToString: Function.prototype.toString.call(WebAssembly.Module),
        compileToString: Function.prototype.toString.call(WebAssembly.compile),
        instantiateToString: Function.prototype.toString.call(WebAssembly.instantiate),
        ctorMatch: ['Module', 'Memory', 'Table', 'Global', 'Instance', 'Tag', 'Exception'].every(
          (k) => WebAssembly[k].prototype.constructor === WebAssembly[k],
        ),
      };

      // First construct via WebAssembly.instantiate (never calling new WebAssembly.Memory/Table/Global!)
      // and verify exported Memory, Table, Global, Instance all throw DataCloneError even when tampered.
      (async () => {
        const { instance } = await WebAssembly.instantiate(exportWasm);
        const expMem = instance.exports.m;
        const expTbl = instance.exports.t;
        const expGlb = instance.exports.g;

        const normal = {
          instance: probe(() => structuredClone(instance)),
          expMem: probe(() => structuredClone(expMem)),
          expTbl: probe(() => structuredClone(expTbl)),
          expGlb: probe(() => structuredClone(expGlb)),
          mem: probe(() => structuredClone(new WebAssembly.Memory({ initial: 1 }))),
          tbl: probe(() => structuredClone(new WebAssembly.Table({ initial: 0, element: 'anyfunc' }))),
          glb: probe(() => structuredClone(new WebAssembly.Global({ value: 'i32' }, 1))),
          tag: probe(() => structuredClone(new WebAssembly.Tag({ parameters: ['i32'] }))),
          exc: probe(() => structuredClone(new WebAssembly.Exception(new WebAssembly.Tag({ parameters: ['i32'] }), [1]))),
        };

        // Reflect.construct(..., Object)
        const rc = {
          mem: probe(() => structuredClone(Reflect.construct(WebAssembly.Memory, [{ initial: 1 }], Object))),
          tbl: probe(() => structuredClone(Reflect.construct(WebAssembly.Table, [{ initial: 0, element: 'anyfunc' }], Object))),
          glb: probe(() => structuredClone(Reflect.construct(WebAssembly.Global, [{ value: 'i32' }, 2], Object))),
          inst: probe(() => structuredClone(Reflect.construct(WebAssembly.Instance, [new WebAssembly.Module(exportWasm)], Object))),
          tag: probe(() => structuredClone(Reflect.construct(WebAssembly.Tag, [{ parameters: ['i32'] }], Object))),
          exc: probe(() => structuredClone(Reflect.construct(WebAssembly.Exception, [new WebAssembly.Tag({ parameters: ['i32'] }), [2]], Object))),
        };

        // Deleted prototype Symbol.toStringTag & spoofed own Symbol.toStringTag
        for (const k of ['Memory', 'Table', 'Global', 'Instance', 'Tag', 'Exception']) {
          delete WebAssembly[k].prototype[Symbol.toStringTag];
        }
        const deletedTag = {
          mem: probe(() => structuredClone(new WebAssembly.Memory({ initial: 1 }))),
          tbl: probe(() => structuredClone(new WebAssembly.Table({ initial: 0, element: 'anyfunc' }))),
          glb: probe(() => structuredClone(new WebAssembly.Global({ value: 'i32' }, 3))),
          inst: probe(() => structuredClone(instance)),
          tag: probe(() => structuredClone(new WebAssembly.Tag({ parameters: [] }))),
          exc: probe(() => structuredClone(new WebAssembly.Exception(new WebAssembly.Tag({ parameters: [] }), []))),
        };
        const spoofedTag = {
          mem: probe(() => structuredClone(Object.defineProperty(new WebAssembly.Memory({ initial: 1 }), Symbol.toStringTag, { value: 'Object' }))),
          glb: probe(() => structuredClone(Object.defineProperty(new WebAssembly.Global({ value: 'i32' }, 4), Symbol.toStringTag, { value: 'Map' }))),
          inst: probe(() => structuredClone(Object.defineProperty(instance, Symbol.toStringTag, { value: 'Object' }))),
        };

        console.log(JSON.stringify({ pre, normal, rc, deletedTag, spoofedTag }));
      })();
    `);
  });

  it('WebAssembly.Module and shared WebAssembly.Memory stay recognized under Reflect.construct, deleted/spoofed tags, and WebAssembly.compile', async () => {
    // ADR-0598 declared loud gap: guest recognizes WasmModule / shared WasmMemory and throws
    // NotImplementedError rather than falling through to plain Object cloning.
    const code = `
      const minWasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
      function featureOf(fn) {
        try { fn(); return 'cloned'; }
        catch (e) { return e.name + ':' + (e.feature || e.message); }
      }
      (async () => {
        const compiled = await WebAssembly.compile(minWasm);
        const modRc = Reflect.construct(WebAssembly.Module, [minWasm], Object);
        const modSpoof = Object.defineProperty(new WebAssembly.Module(minWasm), Symbol.toStringTag, { value: 'Object' });
        delete WebAssembly.Module.prototype[Symbol.toStringTag];
        const modDel = new WebAssembly.Module(minWasm);
        const modNull = Object.setPrototypeOf(new WebAssembly.Module(minWasm), null);

        const smemRc = Reflect.construct(WebAssembly.Memory, [{ initial: 1, maximum: 1, shared: true }], Object);
        const smemSpoof = Object.defineProperty(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }), Symbol.toStringTag, { value: 'Object' });
        delete WebAssembly.Memory.prototype[Symbol.toStringTag];
        const smemDel = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });

        console.log(JSON.stringify({
          compiled: featureOf(() => structuredClone(compiled)),
          modRc: featureOf(() => structuredClone(modRc)),
          modSpoof: featureOf(() => structuredClone(modSpoof)),
          modDel: featureOf(() => structuredClone(modDel)),
          modNull: featureOf(() => structuredClone(modNull)),
          smemRc: featureOf(() => structuredClone(smemRc)),
          smemSpoof: featureOf(() => structuredClone(smemSpoof)),
          smemDel: featureOf(() => structuredClone(smemDel)),
        }));
      })();
    `;
    const guest = await runCode(code, { timeoutMs: 30_000 });
    expect({ stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({ stderr: '', exitCode: 0 });
    expect(JSON.parse(guest.stdout)).toEqual({
      compiled: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)',
      modRc: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)',
      modSpoof: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)',
      modDel: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)',
      modNull: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)',
      smemRc: 'NotImplementedError:isolate-host.structuredClone(shared WebAssembly.Memory)',
      smemSpoof: 'NotImplementedError:isolate-host.structuredClone(shared WebAssembly.Memory)',
      smemDel: 'NotImplementedError:isolate-host.structuredClone(shared WebAssembly.Memory)',
    });
  });

  it('fresh isolate classifying Reflect.construct(WebAssembly.Memory, ..., Object) matches Node', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const m = Reflect.construct(WebAssembly.Memory, [{ initial: 1 }], Object);
      console.log(JSON.stringify(probe(() => structuredClone(m))));
    `);
  });

  it('fresh isolate classifying WebAssembly.Module.prototype.constructor matches Node gap', async () => {
    const code = `
      const minWasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
      const m = new WebAssembly.Module.prototype.constructor(minWasm);
      try { structuredClone(m); console.log('cloned'); }
      catch (e) { console.log(e.name + ':' + e.feature); }
    `;
    const guest = await runCode(code, { timeoutMs: 30_000 });
    expect({ stdout: guest.stdout, stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({
      stdout: 'NotImplementedError:isolate-host.structuredClone(WebAssembly.Module)\n',
      stderr: '',
      exitCode: 0,
    });
  });

  it('fresh isolate classifying vm.runInNewContext Wasm construction matches Node', async () => {
    const code = `
      const vm = require('node:vm');
      const m = vm.runInNewContext('Reflect.construct(WebAssembly.Memory, [{ initial: 1 }], Object)');
      try { structuredClone(m); console.log('cloned'); }
      catch (e) { console.log(e.name); }
    `;
    await expectSameAsNode(code);
  });

  it('WebAssembly constructors preserve Node error stacks and uncaught error reporting (no Object.construct wrapper frame)', async () => {
    // 1. Caught errors: CompileError (Module), TypeError (Memory), and start-function throw (Instance),
    // including Error.stackTraceLimit = 1 where a wrapper frame would displace the user frame.
    const caughtCode = `
      // (module (import "e" "f" (func $f)) (start $f))
      const startWasm = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
        0x02, 0x07, 0x01, 0x01, 0x65, 0x01, 0x66, 0x00, 0x00,
        0x08, 0x01, 0x00,
      ]);
      function firstFrames(fn, limit) {
        const prev = Error.stackTraceLimit;
        Error.stackTraceLimit = limit;
        try {
          fn();
          return [];
        } catch (e) {
          return String(e.stack || '').split('\\n').slice(1, 3).map((l) => l.trim());
        } finally {
          Error.stackTraceLimit = prev;
        }
      }
      function loadBadModule() { return new WebAssembly.Module(new Uint8Array([1, 2, 3, 4])); }
      function loadBadMemory() { return new WebAssembly.Memory({ initial: -1 }); }
      const startMod = new WebAssembly.Module(startWasm);
      function boom() { throw new Error('start-boom'); }
      function runStart() { return new WebAssembly.Instance(startMod, { e: { f: boom } }); }

      const out = {
        modLimit1: firstFrames(loadBadModule, 1),
        memLimit1: firstFrames(loadBadMemory, 1),
        startFrames: firstFrames(runStart, 3),
      };
      console.log(JSON.stringify(out));
    `;
    const oracleCaught = await nodeRun(['-e', caughtCode], { env: {} });
    expect({ stderr: oracleCaught.stderr, status: oracleCaught.status }).toEqual({
      stderr: '',
      status: 0,
    });
    const guestCaught = await runCode(caughtCode, { timeoutMs: 30_000 });
    expect({ stderr: guestCaught.stderr, exitCode: guestCaught.exitCode }).toEqual({
      stderr: '',
      exitCode: 0,
    });
    type FrameReport = { modLimit1: string[]; memLimit1: string[]; startFrames: string[] };
    const oracleFrames = JSON.parse(oracleCaught.stdout) as FrameReport;
    const guestFrames = JSON.parse(guestCaught.stdout) as FrameReport;
    // Top user frames match Node (never displaced by `at Object.construct (node:internal/rifty:...)`).
    expect(guestFrames.modLimit1[0]).toContain('at loadBadModule');
    expect(guestFrames.memLimit1[0]).toContain('at loadBadMemory');
    expect(guestFrames.startFrames[0]).toContain('at boom');
    expect(guestFrames.startFrames[1]).toContain('at runStart');
    expect(JSON.stringify(guestFrames)).not.toContain('Object.construct');
    expect(JSON.stringify(guestFrames)).not.toContain('node:internal/rifty');
    expect(oracleFrames.modLimit1[0]).toContain('at loadBadModule');
    expect(oracleFrames.memLimit1[0]).toContain('at loadBadMemory');
    expect(oracleFrames.startFrames[0]).toContain('at boom');
    expect(oracleFrames.startFrames[1]).toContain('at runStart');

    // 2. Uncaught CompileError: stderr keeps source line + caret (not stripped by a rifty throw site).
    const uncaughtCode =
      'function load() { return new WebAssembly.Module(new Uint8Array([1, 2, 3, 4])); }\nload();';
    const oracleUncaught = await nodeRun(['-e', uncaughtCode], { env: {} });
    const guestUncaught = await runCode(uncaughtCode, { timeoutMs: 30_000 });
    expect(oracleUncaught.status).toBe(1);
    expect(guestUncaught.exitCode).toBe(1);
    expect(guestUncaught.stderr).toContain('function load() { return new WebAssembly.Module');
    expect(guestUncaught.stderr).toContain('^');
    expect(guestUncaught.stderr).toContain('CompileError:');
    expect(guestUncaught.stderr).not.toContain('Object.construct');
  });

  it('Object.prototype.{get,apply,construct} pollution cannot intercept WebAssembly constructors or bypass classification', async () => {
    await expectSameAsNode(`
      ${PROBE_HELPER}
      const hits = [];
      let leakedTarget = null;
      Object.defineProperty(Object.prototype, 'get', {
        __proto__: null,
        configurable: true,
        value(target, prop, receiver) {
          hits.push('get:' + String(prop));
          leakedTarget = target;
          return Reflect.get(target, prop, receiver);
        },
      });
      Object.defineProperty(Object.prototype, 'apply', {
        __proto__: null,
        configurable: true,
        value() {
          hits.push('apply');
          return 'hijacked';
        },
      });
      Object.defineProperty(Object.prototype, 'construct', {
        __proto__: null,
        configurable: true,
        value() {
          hits.push('construct');
          return {};
        },
      });
      const protoAccess = WebAssembly.Memory.prototype === Object.getPrototypeOf(new WebAssembly.Memory({ initial: 1 }));
      const callWithoutNew = probe(() => WebAssembly.Module());
      delete Object.prototype.get;
      delete Object.prototype.apply;
      delete Object.prototype.construct;

      class MyMem extends WebAssembly.Memory {}
      const subMem = new MyMem({ initial: 1 });
      delete WebAssembly.Tag.prototype[Symbol.toStringTag];
      const jsTagNoTag = probe(() => structuredClone(WebAssembly.JSTag));

      console.log(JSON.stringify({
        hits,
        leaked: leakedTarget !== null,
        protoAccess,
        callWithoutNew,
        subMem: probe(() => structuredClone(subMem)),
        jsTagNoTag,
      }));
    `);
  });

  it('allowSharedArrayBuffer: false classifies plain objects, ArrayBuffer, spoofed SharedArrayBuffer tag, and WebAssembly.Memory without throwing', async () => {
    const code = `
      ${PROBE_HELPER}
      const results = {
        plain: probe(() => structuredClone({ a: 1 })),
        ab: probe(() => structuredClone(new Uint8Array([4, 5]).buffer)),
        spoofSab: probe(() => structuredClone({ [Symbol.toStringTag]: 'SharedArrayBuffer', x: 2 })),
        mem: probe(() => structuredClone(new WebAssembly.Memory({ initial: 1 }))),
      };
      console.log(JSON.stringify(results));
    `;
    const guest = await runCode(code, { timeoutMs: 30_000, allowSharedArrayBuffer: false });
    expect({ stderr: guest.stderr, exitCode: guest.exitCode }).toEqual({ stderr: '', exitCode: 0 });
    expect(JSON.parse(guest.stdout)).toEqual({
      plain: { ok: true, kind: 'Object', ctorName: 'Object', keys: ['a'], vals: [1] },
      ab: { ok: true, kind: 'ArrayBuffer', bytes: [4, 5], ctorName: 'ArrayBuffer' },
      spoofSab: { ok: true, kind: 'Object', ctorName: 'Object', keys: ['x'], vals: [2] },
      mem: { ok: false, name: 'DataCloneError', message: '#<Memory> could not be cloned.' },
    });
  });
});
