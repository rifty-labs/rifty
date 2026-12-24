import type { ParityCase } from '../../src/types.ts';

// The (de)serializer classes with a caller's delegates, older formats and damaged bytes.
const c: ParityCase = {
  code: `
const v8 = require('node:v8');
const { Buffer } = require('node:buffer');
const attempt = (label, run) => {
  try { console.log(label, run()); }
  catch (e) { console.log(label, 'threw', e.name, e.code, e.message); }
};
const members = (proto) => Object.getOwnPropertyNames(proto).sort().join();
for (const name of ['Serializer', 'Deserializer', 'DefaultSerializer', 'DefaultDeserializer'])
  console.log(name, v8[name].name, v8[name].length, members(v8[name].prototype));
console.log(v8.serialize.name, v8.serialize.length, v8.deserialize.name, v8.deserialize.length);
console.log(Object.getPrototypeOf(v8.DefaultSerializer) === v8.Serializer, v8.Serializer.prototype._getDataCloneError === Error);

const ser = new v8.Serializer();
ser.writeHeader(); ser.writeUint32(300); ser.writeUint32(-1); ser.writeUint64(0x12345678, 0x9abcdef0);
ser.writeDouble(-1.25); ser.writeRawBytes(new Uint8Array([1, 2, 3])); console.log(ser.writeValue({ a: 'b' }));
ser.writeRawBytes(new DataView(new Uint8Array([7, 8]).buffer, 1));
const bytes = ser.releaseBuffer();
console.log(Buffer.isBuffer(bytes), bytes.toString('hex'), ser.releaseBuffer().length);
const der = new v8.Deserializer(bytes);
console.log(der.buffer === bytes, der.getWireFormatVersion(), der.readHeader(), der.getWireFormatVersion());
console.log(der.readUint32(), der.readUint32(), der.readUint64(), der.readDouble());
console.log(der.readRawBytes(3).toString('hex'), JSON.stringify(der.readValue()), der._readRawBytes(1));
attempt('uint32 at end', () => der.readUint32()); attempt('uint64 at end', () => der.readUint64());
attempt('double at end', () => der.readDouble()); attempt('raw at end', () => der.readRawBytes(1)); attempt('value at end', () => der.readValue());

for (const [label, bad] of [['string', 'x'], ['number', 1], ['nothing', undefined], ['ArrayBuffer', new ArrayBuffer(2)]]) {
  attempt('deserialize ' + label, () => v8.deserialize(bad));
  attempt('writeRawBytes ' + label, () => new v8.Serializer().writeRawBytes(bad));
}
attempt('transfer a non-buffer', () => new v8.Serializer().transferArrayBuffer(1, {}));
attempt('transfer in a non-buffer', () => new v8.Deserializer(Buffer.alloc(1)).transferArrayBuffer(1, {}));

const moved = new Uint8Array([5, 6]).buffer;
const out = new v8.Serializer(); out.transferArrayBuffer(7, moved); out.writeHeader(); out.writeValue([moved, new Uint8Array(moved, 1)]);
const wire = out.releaseBuffer(); console.log(wire.toString('hex'));
const into = new v8.Deserializer(wire); into.transferArrayBuffer(7, moved); into.readHeader();
const [same, view] = into.readValue(); console.log(same === moved, view.buffer === moved, view[0]);
attempt('no transfer', () => { const d = new v8.Deserializer(wire); d.readHeader(); return d.readValue(); });

const plain = new v8.Serializer(); plain.writeHeader();
for (const T of [Uint8Array, Int16Array, Float64Array, BigUint64Array]) plain.writeValue(new T(1));
plain.writeValue(new DataView(new ArrayBuffer(4), 2, 1)); plain.writeValue(new Uint8Array(new ArrayBuffer(2, { maxByteLength: 4 }), 1, 1));
const views = plain.releaseBuffer(); console.log(views.toString('hex'));
const viewReader = new v8.Deserializer(views); viewReader.readHeader();
for (let i = 0; i < 6; i++) { const v = viewReader.readValue(); console.log(v.constructor.name, v.byteOffset, v.byteLength, v.buffer.byteLength, v.buffer.maxByteLength); }

class Host extends v8.Serializer {
  constructor() { super(); this._setTreatArrayBufferViewsAsHostObjects(true); }
  _writeHostObject(view) { this.writeUint32(view.length); this.writeUint32(42); }
  _getDataCloneError(message) { return new RangeError('mine: ' + message); }
  _getSharedArrayBufferId() { return 9; }
}
class HostReader extends v8.Deserializer { _readHostObject() { return { host: [this.readUint32(), this.readUint32()] }; } }
const host = new Host(); host.writeHeader(); const shared = new Uint8Array(3); host.writeValue([shared, shared]);
const hosted = host.releaseBuffer(); console.log(hosted.toString('hex'));
const reader = new HostReader(hosted); reader.readHeader(); const read = reader.readValue();
console.log(JSON.stringify(read), read[0] === read[1]);
attempt('own error', () => host.writeValue(() => 1));
host.releaseBuffer(); host.writeValue(new SharedArrayBuffer(1)); console.log(host.releaseBuffer().toString('hex'));
const bare = new v8.Serializer(); bare._setTreatArrayBufferViewsAsHostObjects(true); attempt('no host writer', () => bare.writeValue(new Uint8Array(1)));
attempt('no host reader', () => { const d = new v8.Deserializer(hosted); d.readHeader(); return d.readValue(); });
attempt('host reader answers no object', () => { const d = new HostReader(hosted); d._readHostObject = () => 1; d.readHeader(); return d.readValue(); });

const readHex = (text) => { const value = v8.deserialize(Buffer.from(text.replaceAll(' ', ''), 'hex')); return JSON.stringify(value) + (Array.isArray(value) ? Object.keys(value) : ''); };
for (const [label, text] of Object.entries({
  'no header': '4906', 'empty': '', 'only header': 'ff0f', 'newer': 'ff10 30', 'no version': 'ff', 'padding': 'ff0f 00 00 5f', 'object count': 'ff0f 3f05 54',
  'utf8 string': 'ff0f 5302d0b1', 'v11 utf8 regexp': 'ff0b 5201 61 02', 'v10 hole': 'ff0a 4102 5f4902 2400 02', 'v11 undefined': 'ff0b 4102 5f4902 2400 02', 'uint32': 'ff0f 55ffffffff0f',
  'unknown tag': 'ff0f 7a7a', 'v12 unknown tag': 'ff0c 21', 'cut string': 'ff0f 220561', 'odd two-byte': 'ff0f 6303 616263', 'cut double': 'ff0f 4e00',
  'bad count': 'ff0f 6f 220161 4902 7b02', 'duplicate key': 'ff0f 6f 220161 4902 220161 4904 7b02', 'object key': 'ff0f 6f 6f7b00 4902 7b01', 'bad reference': 'ff0f 5e05',
  'bad array length': 'ff0f 41ffffffff0f', 'bad dense length': 'ff0f 4101 4902 2400 02', 'bad regexp flags': 'ff0f 52 220161 40', 'bad regexp': 'ff0f 52 220128 00', 'view past end': 'ff0f 420101 56 42 00 02 00',
  'view odd': 'ff0f 4203010203 56 57 01 02 00', 'v13 view': 'ff0d 420101 56 42 00 01', 'v13 view with flags': 'ff0d 41 01 420101 56 42 00 01 00 24 00 01', 'v14 view': 'ff0e 420101 56 42 00 01 00', 'shared': 'ff0f 7500',
  'map odd': 'ff0f 3b 4902 3a 01', 'error cut': 'ff0f 72 54', 'array tail props': 'ff0f 4101 4902 220161 4904 2401 01',
})) attempt(label, () => readHex(text));

const cut = v8.serialize({ list: [1, 'two', { three: new Map([[1, new Date(3)]]) }], error: new Error('x') });
let refused = 0;
for (let length = 0; length < cut.length; length++) try { v8.deserialize(cut.subarray(0, length)); } catch (e) { if (e.message === 'Unable to deserialize cloned data.') refused++; }
console.log('truncations refused', refused === cut.length);
const unaligned = Buffer.concat([Buffer.alloc(1), v8.serialize(new Float64Array([1.5]))]).subarray(1);
console.log(v8.deserialize(unaligned)[0], v8.deserialize(new DataView(unaligned.buffer, unaligned.byteOffset, unaligned.length))[0]);

const headless = (label, ...values) => attempt('no header: ' + label, () => {
  const writer = new v8.DefaultSerializer(); for (const value of values) writer.writeValue(value);
  const data = new v8.DefaultDeserializer(writer.releaseBuffer());
  return values.map(() => JSON.stringify(data.readValue())).join() + data.getWireFormatVersion();
});
headless('string', 'x'); headless('wide', '\u0431'); headless('object', { a: [1, { b: null }], d: new Date(1) }); headless('two', 1, 2);
headless('regexp', /a/g); headless('hole', [1, undefined]); headless('bytes', Buffer.from('a')); headless('error', new Error('x')); headless('map', new Map([[1, 2]]));

`,
};

export default c;
