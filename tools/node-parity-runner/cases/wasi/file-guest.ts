/**
 * Hand-built preview1 guest over the first preopen (fd 3), as case source text (Node and rifty alike).
 * `fileGuest(options, ops, made?)` constructs `node:wasi` WASI with `{ version: 'preview1', ...options }`
 * (then calls `made`, when given) and runs `_start`, which performs `ops` in order:
 *   - `{ write: name, text }` → `path_open(3, name, CREAT|TRUNC)`, then `fd_write(<fd>, text)`
 *   - `{ read: name }` → `path_open(3, name)`, then `fd_read(<fd>, 64 bytes)`
 *   - `{ stat: name }` → `path_filestat_get(3, name)`
 * Returns one string per op: the errno, then what it read (`read`: the text, `stat`: `dir`/`file`).
 */
export const FILE_GUEST_JS = String.raw`
function fileGuestBytes(ops) {
  const sleb = (n) => { const o = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } };
  const uleb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
  const le = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  const str = (s) => [...uleb(s.length), ...new TextEncoder().encode(s)];
  const sec = (id, b) => [id, ...uleb(b.length), ...b];
  const vec = (xs) => [...uleb(xs.length), ...xs.flat()];
  const c = (n) => [0x41, ...sleb(n)];
  const i64 = (n) => [0x42, ...sleb(n)];
  const store = [0x36, 2, 0];
  const load = [0x28, 2, 0];
  // imports: 0 path_open, 1 fd_write, 2 fd_read, 3 path_filestat_get
  const call = (i) => [0x10, i];
  const code = [];
  const data = [];
  let p = 8192;
  const bytesAt = (bytes) => { const at = p; p += bytes.length + 16; data.push([at, bytes]); return at; };
  ops.forEach((op, i) => {
    const errAt = 4096 + 16 * i;
    const name = new TextEncoder().encode(op.write ?? op.read ?? op.stat);
    const path = bytesAt([...name]);
    if (op.stat !== undefined) {
      const buf = 1024 * (i + 1) + 65536;
      code.push(...c(errAt), ...c(3), ...c(1), ...c(path), ...c(name.length), ...c(buf), ...call(3), ...store);
      return;
    }
    const fdAt = errAt + 8;
    const write = op.write !== undefined;
    // FD_WRITE | FD_READ; CREAT | TRUNC for a write.
    code.push(...c(errAt), ...c(3), ...c(0), ...c(path), ...c(name.length), ...c(write ? 9 : 0),
      ...i64(write ? 64 : 2), ...i64(0), ...c(0), ...c(fdAt), ...call(0), ...store);
    const iov = p; p += 16;
    const buf = write ? bytesAt([...new TextEncoder().encode(op.text)]) : (p += 80) - 80;
    data.push([iov, [...le(buf), ...le(write ? new TextEncoder().encode(op.text).length : 64)]]);
    // Only once path_open succeeded: fd_write/fd_read on the opened fd, n at iov + 8.
    code.push(...c(errAt), ...load, 0x45, 0x04, 0x40,
      ...c(errAt + 4), ...c(fdAt), ...load, ...c(iov), ...c(1), ...c(iov + 8), ...call(write ? 1 : 2), ...store,
      0x0b);
    op.iov = iov;
    op.buf = buf;
  });
  const body = [0, ...code, 0x0b];
  const imp = (name, type) => [...str('wasi_snapshot_preview1'), ...str(name), 0, type];
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...sec(1, vec([
      [0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f],
      [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f],
      [0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f],
      [0x60, 0, 0],
    ])),
    ...sec(2, vec([imp('path_open', 0), imp('fd_write', 1), imp('fd_read', 1), imp('path_filestat_get', 2)])),
    ...sec(3, vec([[3]])),
    ...sec(5, vec([[0, 4]])),
    ...sec(7, vec([[...str('memory'), 2, 0], [...str('_start'), 0, 4]])),
    ...sec(10, vec([[...uleb(body.length), ...body]])),
    ...sec(11, vec(data.map(([at, b]) => [0, ...c(at), 0x0b, ...uleb(b.length), ...b]))),
  ]);
}
function fileGuest(options, ops, made) {
  const { WASI } = require('node:wasi');
  const wasi = new WASI({ version: 'preview1', ...options });
  if (made) made();
  const bytes = fileGuestBytes(ops);
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), wasi.getImportObject());
  wasi.start(instance);
  const view = new DataView(instance.exports.memory.buffer);
  const u32 = (at) => view.getUint32(at, true);
  return ops.map((op, i) => {
    const errAt = 4096 + 16 * i;
    if (op.stat !== undefined) {
      const kind = { 3: 'dir', 4: 'file' }[view.getUint8(1024 * (i + 1) + 65536 + 16)];
      return u32(errAt) ? String(u32(errAt)) : '0 ' + kind;
    }
    if (u32(errAt)) return String(u32(errAt));
    if (op.write !== undefined) return '0 ' + u32(errAt + 4);
    const text = new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, op.buf, u32(op.iov + 8)));
    return '0 ' + u32(errAt + 4) + ' ' + text;
  });
}
`;
