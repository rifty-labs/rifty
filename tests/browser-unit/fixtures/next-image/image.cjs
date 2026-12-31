// Writes the picture (`node image.cjs make`), or starts `next start` and asks it for that picture
// as a browser does: the URLs `next/image` put on the page, with and without webp in `Accept`.
const { spawn } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const zlib = require('node:zlib');

function picture(side) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((side * 3 + 1) * side);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      rows.set([x & 255, y & 255, (x ^ y) & 255], y * (side * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function ask(origin) {
  const sharp = require('sharp');
  const page = await (await fetch(origin)).text();
  const urls = [...page.matchAll(/\/_next\/image\?[^" ]+/g)].map(([url]) =>
    url.replaceAll('&amp;', '&'),
  );
  // Twice: the second time from the copy Next keeps on the disk.
  for (const url of [...new Set(urls), ...new Set(urls)])
    for (const accept of ['*/*', 'image/avif,image/webp,*/*']) {
      const answer = await fetch(new URL(url, origin), { headers: { accept } });
      const bytes = Buffer.from(await answer.arrayBuffer());
      const { format, width, height } = await sharp(bytes).metadata();
      const type = answer.headers.get('content-type');
      const cache = answer.headers.get('x-nextjs-cache');
      console.log(
        `${url} ${answer.status} ${type} ${format} ${width}x${height} ${bytes.length} ${cache}`,
      );
    }
  const original = await fetch(new URL('/p.png', origin));
  console.log(`/p.png ${original.status} ${(await original.arrayBuffer()).byteLength}`);
}

if (process.argv[2] === 'make') {
  mkdirSync('public', { recursive: true });
  writeFileSync('public/p.png', picture(400));
} else {
  const port = 5377;
  const next = spawn(process.execPath, [
    require.resolve('next/dist/bin/next'),
    'start',
    '-p',
    port,
  ]);
  let log = '';
  let asked = false;
  const read = (chunk) => {
    log += chunk;
    if (asked || !log.includes('Ready')) return;
    asked = true;
    ask(`http://localhost:${port}/`)
      .catch((error) => console.log(error, log))
      .finally(() => {
        if (log.includes('⨯')) console.log(log);
        next.kill();
      });
  };
  next.stdout.on('data', read);
  next.stderr.on('data', read);
  next.on('exit', () => {
    if (!asked) console.log('next start ended', log);
  });
}
