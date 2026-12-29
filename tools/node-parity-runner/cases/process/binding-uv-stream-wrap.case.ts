import { syncChildCase } from '../../src/sync-child-case.ts';

/** What `handle-thing` (`spdy`, shields' server) reads as it loads: libuv's codes and the names of a stream's numbers. */
export default syncChildCase(
  `
const uv = process.binding('uv');
console.log(Object.keys(uv).join());
console.log(uv === process.binding('uv'), Object.getOwnPropertyDescriptor(uv, 'UV_EOF'));
console.log(uv.UV_EOF, uv.UV_ECONNRESET, uv.UV_ECANCELED, uv.errname(uv.UV_EOF), uv.getErrorMessage(-2), uv.errname(-99999));
const { getSystemErrorMap } = require('node:util');
console.log(JSON.stringify([...uv.getErrorMap()]) === JSON.stringify([...getSystemErrorMap()]));
console.log([...getSystemErrorMap()].every(([code, [name]]) => uv['UV_' + name] === code));
for (const name of ['errname', 'getErrorMap', 'getErrorMessage']) {
  const { value, ...how } = Object.getOwnPropertyDescriptor(uv, name);
  console.log(value.name, value.length, how);
}
const wrap = process.binding('stream_wrap');
console.log(Object.keys(wrap), wrap === process.binding('stream_wrap'));
console.log(wrap.kReadBytesOrError, wrap.kArrayBufferOffset, wrap.kBytesWritten, wrap.kLastWriteWasAsync);
`,
  { expectedPhysicalWorkers: 1 },
);
