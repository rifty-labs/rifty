import type { ParityCase } from '../../src/types.ts';

// What `v8`'s (de)serializers show before anything is serialized: rifty reads their codec at the
// first one made (ADR-0640).
const c: ParityCase = {
  code: `
const v8 = require('node:v8');
const shape = (o, key) => {
  const d = Object.getOwnPropertyDescriptor(o, key);
  const at = [key, d.enumerable, d.writable, d.configurable, typeof d.value];
  return typeof d.value === 'function' ? [...at, d.value.name, d.value.length].join() : at.join();
};
const NAMES = ['Serializer', 'Deserializer', 'DefaultSerializer', 'DefaultDeserializer'];
for (const name of [...NAMES, 'serialize', 'deserialize']) console.log(shape(v8, name));
for (const name of NAMES) {
  const { prototype } = v8[name];
  console.log(name);
  for (const key of Object.getOwnPropertyNames(prototype).sort()) console.log(' ', shape(prototype, key));
  const parent = Object.getPrototypeOf(v8[name]);
  console.log(' ', parent === Function.prototype || parent.name, Object.prototype.toString.call(prototype));
}
console.log(v8.serialize === require('v8').serialize, v8.Serializer === v8.Serializer.prototype.constructor);
for (const call of [
  () => v8.Serializer.prototype.writeHeader.call({}),
  () => v8.Deserializer.prototype.readHeader.call(v8.Serializer.prototype),
  () => v8.Serializer(),
  () => { const { writeHeader } = v8.Serializer.prototype; writeHeader(); },
  () => v8.Deserializer.prototype.readHeader.call(5),
]) try { call(); } catch (e) { console.log(e.name, e.message); }

class Own extends v8.Serializer { constructor() { super(); this.mine = 1; } writeValue(v) { console.log('own', v); return super.writeValue(v); } }
const own = new Own();
console.log(own instanceof v8.Serializer, own instanceof v8.DefaultSerializer, Object.keys(own).join());
own.writeHeader(); console.log(own.writeValue([1]));
const from = new v8.DefaultDeserializer(own.releaseBuffer());
console.log(from instanceof v8.Deserializer, shape(from, 'buffer'), from.readHeader(), from.readValue());
const refusing = new v8.Serializer();
refusing._getDataCloneError = class Mine extends Error {};
try { refusing.writeValue(() => {}); } catch (e) { console.log(e.constructor.name, e.message); }
Error.prepareStackTrace = (error, sites) => sites.map((site) => typeof site.getFileName());
try { v8.serialize(() => {}); } catch (e) { console.log(new Set(e.stack)); }
`,
};
export default c;
