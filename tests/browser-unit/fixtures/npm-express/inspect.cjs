const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

const tree = [];
function visit(path) {
  const stat = fs.lstatSync(path);
  const mode = stat.mode & 0o7777;
  if (stat.isSymbolicLink()) tree.push([path, mode, 'link', fs.readlinkSync(path)]);
  else if (stat.isDirectory()) {
    tree.push([path, mode, 'dir']);
    for (const name of fs.readdirSync(path).sort()) visit(join(path, name));
  } else {
    const data = fs.readFileSync(path);
    tree.push([path, mode, 'file', data.length, createHash('sha256').update(data).digest('hex')]);
  }
}
visit('.');
console.log(
  JSON.stringify({
    tree,
    lock: fs.readFileSync('package-lock.json', 'base64'),
    hidden: fs.readFileSync('node_modules/.package-lock.json', 'base64'),
  }),
);
