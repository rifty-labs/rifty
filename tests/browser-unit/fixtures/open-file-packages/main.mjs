import { once } from 'node:events';
// Real packages over a file that is renamed, replaced or unlinked under an open descriptor.
import fs from 'node:fs';
import { JSONFilePreset } from 'lowdb/node';
import pino from 'pino';
import winston from 'winston';
import writeFileAtomic from 'write-file-atomic';

const say = (...a) => console.log(...a.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))));
const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
const byFd = (fd) => {
  const b = Buffer.alloc(fs.fstatSync(fd).size);
  return b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0));
};
fs.rmSync('w', { recursive: true, force: true });
fs.mkdirSync('w');

// write-file-atomic: a reader mid-way through the old file ends on the old file.
{
  const f = 'w/config.json';
  await writeFileAtomic(f, 'old '.repeat(50000));
  const rs = fs.createReadStream(f, { highWaterMark: 65536, encoding: 'latin1' });
  let got = '';
  for await (const chunk of rs) {
    if (got === '') await writeFileAtomic(f, 'NEW '.repeat(50000), { mode: 0o600 });
    got += chunk;
  }
  say(
    'write-file-atomic stream',
    got.length,
    got === 'old '.repeat(50000),
    read(f).slice(0, 8),
    (fs.statSync(f).mode & 0o777).toString(8),
  );
  const fd = fs.openSync(f, 'r+');
  writeFileAtomic.sync(f, 'third');
  fs.writeSync(fd, 'mine', 0);
  say(
    'write-file-atomic sync',
    byFd(fd).slice(0, 8),
    fs.fstatSync(fd).nlink,
    read(f),
    fs.readdirSync('w'),
  );
  fs.closeSync(fd);
}
// lowdb (steno: write `.db.json.tmp`, rename over): the same.
{
  const db = await JSONFilePreset('w/db.json', { posts: [] });
  await db.write();
  const fd = fs.openSync('w/db.json', 'r+');
  await db.update(({ posts }) => posts.push('hello'));
  await Promise.all([1, 2, 3].map((n) => db.update(({ posts }) => posts.push(n))));
  fs.writeSync(fd, 'XX', 0);
  const again = await JSONFilePreset('w/db.json', { posts: ['default'] });
  say('lowdb', byFd(fd), again.data, fs.readdirSync('w'));
  fs.closeSync(fd);
}
// pino: logrotate's rename; lines until `reopen()` belong to the rotated file.
{
  const dest = pino.destination({ dest: 'w/pino.log', sync: true });
  const log = pino({ base: null, timestamp: false }, dest);
  log.info('one');
  fs.renameSync('w/pino.log', 'w/pino.log.1');
  log.info('two');
  fs.writeFileSync('w/pino.log', '');
  log.info('three');
  dest.reopen();
  await once(dest, 'ready');
  log.info('four');
  fs.unlinkSync('w/pino.log');
  log.info('lost');
  say('pino', read('w/pino.log.1'), read('w/pino.log'));
  dest.end();
}
// winston: its own rotation by size, then a rename under it.
{
  const file = new winston.transports.File({
    filename: 'w/app.log',
    maxsize: 60,
    maxFiles: 3,
    tailable: true,
  });
  const log = winston.createLogger({ format: winston.format.simple(), transports: [file] });
  // Each step waits for winston's own events, no clock: a line's `logged`, and a full file's successor `open`.
  const line = async (text, fills) => {
    const seen = [once(file, 'logged'), fills && once(file, 'open')];
    log.info(text);
    await Promise.all(seen);
  };
  await once(file, 'open');
  for (let i = 0; i < 8; i++) await line(`line ${i} ${'x'.repeat(10)}`, i % 3 === 2);
  fs.renameSync('w/app.log', 'w/moved.log');
  await line('after', true);
  const done = once(file, 'finish');
  log.end();
  await done;
  for (const n of fs.readdirSync('w').filter((n) => /^(app|moved)/.test(n)))
    say('winston', n, read(`w/${n}`));
}
