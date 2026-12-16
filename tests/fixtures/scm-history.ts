// A guest tool writes nanoseconds where Git expects seconds. Only the author
// time is out of range. Git can still walk and commit on top of this history.
export const WRITE_COMMIT = String.raw`
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const deflate = require('node:util').promisify(require('node:zlib').deflate);
const [timestamp, subject] = process.argv.slice(2);
async function write(type, body) {
  const bytes = Buffer.from(type + ' ' + Buffer.byteLength(body) + '\0' + body);
  const oid = createHash('sha1').update(bytes).digest('hex');
  const dir = '.git/objects/' + oid.slice(0, 2);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/' + oid.slice(2), await deflate(bytes));
  return oid;
}
(async () => {
  const ref = '.git/' + fs.readFileSync('.git/HEAD', 'utf8').trim().slice(5);
  if (timestamp) {
    const tree = await write('tree', '');
    const oid = await write('commit', 'tree ' + tree + '\nauthor Ada <a@example.test> ' +
      timestamp + ' +0000\ncommitter Ada <a@example.test> 1700000000 +0000\n\n' + subject + '\n');
    fs.writeFileSync(ref, oid + '\n');
  }
  console.log(fs.readFileSync(ref, 'utf8').trim());
})();
`;
