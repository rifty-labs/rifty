const fs = require('node:fs');
const s = require('node:stream');
const p = process.stdin;
const spec = process.argv[2];
const op = spec.replace(/^pause-/, '');
function mark(v) {
  process.stdout.write(`@${v};`);
}
const bytes = (b) => mark(`b=${b === null ? 'null' : Buffer.from(b).toString('hex')}`);
function failure(e) {
  mark(`error=${e.feature || e.code || e.name}`);
}
try {
  if (spec.startsWith('pause-')) p.pause();
  if (op === 'stat') {
    const a = fs.fstatSync(0);
    mark(
      a.isFIFO()
        ? 'fifo'
        : a.isFile()
          ? 'file'
          : a.isCharacterDevice()
            ? 'char'
            : a.isSocket()
              ? 'socket'
              : 'other',
    );
  } else if (op === 'sync') {
    const b = Buffer.alloc(20);
    const n = fs.readSync(0, b, 0, 20, null);
    bytes(b.subarray(0, n));
  } else {
    const src = op === 'fs' ? fs.createReadStream(null, { fd: 0 }) : p;
    src.on('error', failure);
    for (const ev of ['end', 'close', 'pause', 'resume']) src.on(ev, () => mark(ev));
    if (op === 'data' || op === 'fs') src.on('data', bytes);
    if (op === 'readable')
      src.on('readable', () => {
        mark('readable');
        for (let b = src.read(); b !== null; b = src.read()) bytes(b);
      });
    if (op === 'read' || op === 'read2') bytes(op === 'read' ? src.read() : src.read(2));
    if (op === 'iterate')
      (async () => {
        for await (const b of src) bytes(b);
        mark('done');
      })().catch(failure);
    if (op === 'pipe' || op === 'pipeline') {
      const sink = new s.Writable({
        write(b, _, cb) {
          bytes(b);
          cb();
        },
      });
      sink.on('finish', () => mark('finish'));
      sink.on('error', failure);
      if (op === 'pipe') src.pipe(sink);
      else s.pipeline(src, sink, (e) => (e ? failure(e) : mark('pipeline')));
    }
    if (op === 'resume') src.resume();
    if (op === 'encoding') {
      src.setEncoding('utf8');
      src.on('data', (b) => {
        mark(typeof b);
        bytes(b);
      });
    }
    if (op === 'destroy') src.destroy();
    if (op === 'unref') {
      src.unref();
      mark('unref');
    }
  }
} catch (e) {
  failure(e);
}
