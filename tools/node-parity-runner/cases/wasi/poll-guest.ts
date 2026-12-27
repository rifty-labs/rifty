/**
 * Case source text: `calls` = the imports of a memory-only `node:wasi` instance. `poll(subscriptions)` answers
 * `[errno, ...events]`, an event `[userdata, errno, type, nbytes, flags]`. A subscription is
 * `{ clock, ms }`, `{ clock, until }` (absolute, ms), `{ read: fd }` or `{ write: fd }`; its userdata is its index + 1.
 */
export const WASI_POLL_JS = String.raw`
process.removeAllListeners('warning'); // Node: ExperimentalWarning
const { WASI } = require('node:wasi');
const instance = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(
  [0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 0, 1, 7, 10, 1, 6, 109, 101, 109, 111, 114, 121, 2, 0])));
const wasi = new WASI({ version: 'preview1', preopens: { '/': process.cwd() } });
wasi.initialize(instance);
const calls = wasi.wasiImport;
const view = new DataView(instance.exports.memory.buffer);
const bytes = new Uint8Array(instance.exports.memory.buffer);
function name(text) {
  bytes.set(new TextEncoder().encode(text), 12000);
  return [12000, text.length];
}
function poll(subscriptions) {
  bytes.fill(0, 0, 9000);
  subscriptions.forEach((one, i) => {
    const at = i * 48;
    view.setBigUint64(at, BigInt(i + 1), true);
    view.setUint8(at + 8, one.type ?? ('read' in one ? 1 : 'write' in one ? 2 : 0));
    view.setUint32(at + 16, one.read ?? one.write ?? one.clock ?? 0, true);
    if ('clock' in one) view.setBigUint64(at + 24, BigInt((one.until ?? one.ms) * 1e6), true);
    if ('until' in one) view.setUint16(at + 40, 1, true);
  });
  const errno = calls.poll_oneoff(0, 4096, subscriptions.length, 8192);
  const events = errno ? 0 : view.getUint32(8192, true);
  return [errno, ...Array.from({ length: events }, (_, i) => {
    const at = 4096 + i * 32;
    return [Number(view.getBigUint64(at, true)), view.getUint16(at + 8, true), view.getUint8(at + 10),
      Number(view.getBigUint64(at + 16, true)), view.getUint16(at + 24, true)];
  })];
}
function readStdin() {
  view.setUint32(9000, 9100, true);
  view.setUint32(9004, 64, true);
  const errno = calls.fd_read(0, 9000, 1, 9008);
  return [errno, new TextDecoder().decode(bytes.slice(9100, 9100 + view.getUint32(9008, true)))];
}
`;
