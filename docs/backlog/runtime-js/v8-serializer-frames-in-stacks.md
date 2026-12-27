---
area: runtime-js
status: draft
title: "Frames of rifty's V8 serializer stand in a program's stack and push its own out"
created: 2026-12-27
why: "`v8.serialize([{ get a() { throw … } }])`: the stack Node prints names the function that called it, rifty's ten frames end before it"
sources: [docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md]
code: [packages/runtime-js/src/builtins/v8-serdes/serializer.ts, packages/runtime-js/src/builtins/v8-serdes/deserializer.ts]
---

## Context

Found 2026-12-27 in the review of the start set's first-use files; as old as the serializer. Node v24.16.0: V8 walks the
value in C++, no frame. rifty walks it in JS, about four frames a level, and `Error.stackTraceLimit` is 10.

An error the program throws while it is serialized or read (case A: 7 shapes × a getter under `v8.serialize`, a
getter under its own `Serializer`, `_writeHostObject`, `_readHostObject`): is the calling function in the stack?
Node 28 of 28; rifty 11, lost in 17:

| shape | getter, `v8.serialize` | getter, own `Serializer` | `_writeHostObject` | `_readHostObject` |
|---|---|---|---|---|
| the value itself | kept | kept | kept | kept |
| in an array, a `Map`, a `Set` | lost | lost | kept | kept |
| in an object | lost | lost | lost | kept |
| in two arrays, in an object's array | lost | lost | lost | lost |

A value the serializer refuses (case B, red): Node's stack begins at the call, rifty's with `#refuse`, `#receiver`,
`#object`. `Error.captureStackTrace` above the public method makes these as Node's at any depth (tried, green); it cannot
help case A, whose error is the program's.

Seen beside it: the classes' methods are not enumerable and count parameters (Node: enumerable, `length` 0), and one called
on a foreign receiver says `Cannot read private member …`, Node `Illegal invocation`.

## Question

Does a walk without recursion (its own stack of values) pay for itself, or is `captureStackTrace` for case B enough?

## Cases

Each is the `code` of a parity case.

A:

```js
const v8 = require('node:v8');
const fail = () => { throw new Error('mine'); };
const row = (name, call) => { try { (function program() { call(); })(); } catch (e) { const full = e.stack.includes('program'); console.log(name + ': ' + full); } };
const wrap = { flat: (v) => v, array: (v) => [v], object: (v) => ({ v }), map: (v) => new Map([[1, v]]), set: (v) => new Set([v]), two: (v) => [[v]], objarr: (v) => ({ v: [v] }) };
for (const [n, w] of Object.entries(wrap)) {
  row('getter ' + n, () => v8.serialize(w({ get a() { return fail(); } })));
  row('getter own ' + n, () => { const s = new v8.Serializer(); s.writeValue(w({ get a() { throw new Error('mine'); } })); });
  row('host view ' + n, () => { const s = new v8.Serializer(); s._setTreatArrayBufferViewsAsHostObjects(true); s._writeHostObject = fail; s.writeValue(w(new Uint8Array(1))); });
  row('read host ' + n, () => { const s = new v8.Serializer(); s._setTreatArrayBufferViewsAsHostObjects(true); s._writeHostObject = () => {}; s.writeHeader(); s.writeValue(w(new Uint8Array(1))); const d = new v8.Deserializer(s.releaseBuffer()); d._readHostObject = fail; d.readHeader(); d.readValue(); });
}
```

B:

```js
const v8 = require('node:v8');
const frames = (error) => error.stack.split('\n').slice(1, 3).map((line) => line.trim().split(' ').slice(0, 2).join(' ').replace(/^at \/.*/, 'at the program')).join();
const deep = (value) => ({ a: { b: [new Map([[1, { c: { d: { value } } }]])] } });
const attempt = (what, call) => {
  try { console.log(what, call()); } catch (error) { console.log(what, error.name, error.message, frames(error)); }
};
function saveCache(value) { return v8.serialize(value); }
for (const value of [() => {}, new SharedArrayBuffer(1), Symbol('s')]) {
  attempt('serialize', () => saveCache(value));
  attempt('deep', () => saveCache(deep(value)));
}
const own = () => new v8.Serializer();
attempt('no delegate', function direct() { const s = own(); s._getDataCloneError = Error; s.writeValue(deep(() => {})); });
attempt('no host object', function direct() { const s = own(); s._setTreatArrayBufferViewsAsHostObjects(true); s.writeValue(deep(new Uint8Array(1))); });
attempt('bad bytes', function direct() { own().writeRawBytes(1); });
attempt('its own error', function direct() {
  const s = own();
  s._getDataCloneError = (message) => Object.assign(new RangeError(message), { stack: 'x\n  at mine' });
  s.writeValue(deep(() => {}));
});
let gets = 0;
attempt('read once', function direct() {
  const s = own();
  Object.defineProperty(s, '_getDataCloneError', { get() { gets++; return Error; } });
  s.writeValue(() => {});
});
console.log(gets);
const views = own();
views._setTreatArrayBufferViewsAsHostObjects(true);
views._writeHostObject = () => {};
views.writeHeader();
views.writeValue(deep(new Uint8Array(1)));
const bytes = views.releaseBuffer();
function readCache(host) { const d = new v8.Deserializer(bytes); if (host) d._readHostObject = host; d.readHeader(); return d.readValue(); }
attempt('no reader', () => readCache());
attempt('reads no object', () => readCache(() => 1));
attempt('cut', () => v8.deserialize(v8.serialize(deep(1)).subarray(0, 20)));
```

## Challenge

challenge: 2026-12-27 — finding capture; no premise critic (README §Challenge)
