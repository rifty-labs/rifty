import type { ParityCase } from '../../src/types.ts';

// What V8 refuses, however deep: the stack starts at the program's call, so its frames are in it.
export default {
  code: `
const v8 = require('node:v8');
const frames = (error) => error.stack.split('\\n').slice(1, 3).map((line) => line.trim().split(' ').slice(0, 2).join(' ').replace(/^at \\/.*/, 'at the program')).join();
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
  s._getDataCloneError = (message) => Object.assign(new RangeError(message), { stack: 'x\\n  at mine' });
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
`,
} satisfies ParityCase;
