// A server that writes files of each kind as it starts, then ends as `/end?how=` says.
const fs = require('node:fs');
const http = require('node:http');

const port = Number(process.argv[2]);
const name = process.argv[3];
fs.appendFileSync('starts.txt', `${name} `);
fs.writeFileSync(`${name}-new.txt`, 'new');
fs.writeFileSync('over.txt', `over by ${name}`);
fs.rmSync('gone.txt', { force: true });
fs.mkdirSync(`${name}-dir/empty`, { recursive: true });
fs.writeFileSync(`${name}-dir/nested.txt`, 'nested');
fs.rmSync(`${name}-link`, { force: true });
fs.symlinkSync(`${name}-new.txt`, `${name}-link`);
fs.writeFileSync(`${name}-big.bin`, Buffer.alloc(8 << 20, 7));
fs.mkdirSync(`${name}-many`, { recursive: true });
for (let at = 0; at < 200; at++) fs.writeFileSync(`${name}-many/${at}.txt`, String(at));
fs.writeFileSync(`${name}-stat.txt`, 'stat');
fs.chmodSync(`${name}-stat.txt`, 0o640);
fs.utimesSync(`${name}-stat.txt`, 1000, 2000);
process.on('exit', (code) => fs.writeFileSync(`${name}-exit.txt`, `exit ${code}`));

const ends = {
  exit: () => process.exit(3),
  throw: () => {
    throw new Error('ended');
  },
  close: () => {
    process.once('beforeExit', () => fs.writeFileSync(`${name}-before-exit.txt`, 'before'));
    fs.writeFile(`${name}-pending.txt`, 'pending', () =>
      fs.writeFileSync(`${name}-callback.txt`, 'callback'),
    );
    server.close();
    server.closeAllConnections();
  },
  // Node leaves it whole, empty or absent: the exit does not wait for the write.
  writing: () => {
    fs.writeFile(`${name}-writing.bin`, Buffer.alloc(32 << 20, 1), () => {});
    setImmediate(() => process.exit(0));
  },
};
// In rifty alone: the image of the files is read in this realm, and what it throws may refuse to be text.
const refuse = () => {
  throw new Error('refused');
};
const thrown = {
  error: new Error('no sort'),
  'no error': Object.create(null),
  'symbol message': Object.assign(new Error(), { message: Symbol('no sort') }),
  'message getter throws': Object.defineProperty(new Error(), 'message', { get: refuse }),
  'toString throws': { toString: refuse },
  text: 'no sort',
  'longest string': 'x'.repeat(require('node:buffer').constants.MAX_STRING_LENGTH),
  'frozen proxy': new Proxy(Object.freeze({}), { get: refuse, getPrototypeOf: refuse }),
};
for (const [what, error] of Object.entries(thrown))
  ends[what] = () => {
    Array.prototype.sort = () => {
      throw error;
    };
    process.exit(3);
  };
const server = http.createServer((req, res) => {
  const how = new URL(req.url, 'http://localhost').searchParams.get('how');
  res.end('ok', () => setTimeout(ends[how], 20));
});
server.keepAliveTimeout = 100;
server.listen(port, () => console.log('up'));
