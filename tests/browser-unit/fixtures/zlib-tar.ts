import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// npm 11.21.3's tar 7.5.22 CommonJS bundle includes minizlib. Split a real package
// over multiple writes and compare all extracted paths and bytes with the same run in Node.
export const tarProgram = 'extract.cjs';
export const tarFiles = new Map([
  ['tar.cjs', readFileSync(createRequire(import.meta.url).resolve('tar'))],
  ['package.tgz', readFileSync('tests/integration/fixtures/registry/local-npx/acorn-8.15.0.tgz')],
  [
    tarProgram,
    Buffer.from(`
const fs = require('node:fs');
const archive = fs.readFileSync('package.tgz');
fs.mkdirSync('out');
const x = require('./tar.cjs').x({
  cwd: 'out', strip: 1, noChmod: true, noMtime: true, preserveOwner: false,
  filter: (_, entry) => !/Link$/.test(entry.type)
});
x.on('end', () => {
  const tree = require('node:crypto').createHash('sha256');
  let files = 0;
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const path = dir + '/' + name;
      if (fs.statSync(path).isDirectory()) walk(path);
      else {
        tree.update(path).update('\\0').update(fs.readFileSync(path)).update('\\0');
        files++;
      }
    }
  }
  walk('out');
  console.log(files, tree.digest('hex'));
});
for (let i = 0; i < archive.length; i += 65536) x.write(archive.subarray(i, i + 65536));
x.end();
`),
  ],
]);
