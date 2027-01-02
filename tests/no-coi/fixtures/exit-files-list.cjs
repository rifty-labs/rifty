// The tree under the cwd, links not followed; the programs that run there left out.
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const own = new Set([
  'node_modules',
  'serve.cjs',
  'quiet.cjs',
  'slow.cjs',
  'list.cjs',
  'command.cjs',
]);
const tree = {};
const walk = (dir) => {
  for (const name of fs.readdirSync(dir).sort()) {
    if (dir === '.' && own.has(name)) continue;
    const path = dir === '.' ? name : `${dir}/${name}`;
    const stat = fs.lstatSync(path);
    if (stat.isSymbolicLink()) tree[path] = `link ${fs.readlinkSync(path)}`;
    else if (stat.isDirectory()) {
      tree[path] = 'dir';
      walk(path);
    } else {
      const data = fs.readFileSync(path);
      const kept = name.endsWith('-stat.txt')
        ? ` ${(stat.mode & 0o777).toString(8)} ${stat.atimeMs} ${stat.mtimeMs}`
        : '';
      tree[path] =
        data.length > 64
          ? `${data.length} ${createHash('sha1').update(data).digest('hex')}`
          : data.toString() + kept;
    }
  }
};
walk('.');
console.log(JSON.stringify(tree));
