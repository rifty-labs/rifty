import type { ParityCase } from '../../src/types.ts';

/** The forms of `fs.glob`: callback, `util.promisify`, iterator, `Dirent`s, arguments Node refuses, replaced `fs` members. */
const c: ParityCase = {
  code: `
const fs = require('node:fs');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
fs.mkdirSync('p/src/deep', { recursive: true });
fs.mkdirSync('p/node_modules/dep', { recursive: true });
for (const f of ['p/index.js', 'p/readme.txt', 'p/src/a.js', 'p/src/b.ts', 'p/src/deep/c.js', 'p/node_modules/dep/index.js'])
  fs.writeFileSync(f, '');
fs.symlinkSync('src', 'p/link');
const cwd = 'p';
const fail = (e) => [e.name, e.code, e.message.split('\\n')[0], e instanceof TypeError, Object.keys(e)].join(' ');
const show = (label, run) => {
  try { console.log(label, JSON.stringify(run())); } catch (e) { console.log(label, 'threw', fail(e)); }
};
console.log([fs.glob, fs.globSync, fsp.glob, fs.promises.glob].map((f) => f.name + f.length).join());
show('braces', () => fs.globSync('**/*.{js,ts}', { cwd, exclude: ['node_modules/**'] }));
show('exclude function', () => fs.globSync('**/*.js', { cwd, exclude: (name) => name === 'node_modules' }));
show('several', () => fs.globSync(['*.txt', 'src/*'], { cwd }));
show('absolute', () => fs.globSync(path.resolve('p/src/*.js')).map((f) => path.relative('p', f)));
show('url', () => fs.globSync('*', { cwd: pathToFileURL('p') }));
show('no directory', () => fs.globSync('**', { cwd: 'gone' }));
show('empty', () => fs.globSync([], { cwd }));
show('empty text', () => fs.globSync('', { cwd }));
for (const e of fs.globSync(['src/*', '.', 'link'], { cwd, withFileTypes: true }))
  console.log('entry', e.name, e.parentPath, e.isFile(), e.isDirectory(), e.isSymbolicLink(), e instanceof fs.Dirent, e.constructor.name);
for (const [pattern, options] of [[undefined], [null], [5], [[5]], [{}], ['*', null], ['*', 5], ['*', { cwd: 5 }],
  ['*', { cwd: 5, exclude: ['a'] }], ['*', { cwd: new URL('http://a/') }], ['*', { exclude: 1 }], ['*', { exclude: [1] }],
  ['*', { followSymlinks: 1 }], ['*', { cwd: null, exclude: null, followSymlinks: null }], ['x'.repeat(65537)]])
  show('arguments', () => fs.globSync(pattern, options));
show('no callback', () => fs.glob('*', { cwd }));
show('callback type', () => fs.glob('*', 'x'));
show('callback form checks at the call', () => fs.glob(5, () => {}));
const iterator = fsp.glob(5);
console.log(Object.prototype.toString.call(iterator), typeof iterator[Symbol.asyncIterator]);
process.removeAllListeners('unhandledRejection'); // an earlier case's: the runner's programs share a realm
process.once('unhandledRejection', (error) => console.log('unhandled', error.message));
(async () => {
  await iterator.next().catch((e) => console.log('iterator', fail(e)));
  for await (const file of fsp.glob('**/c.js', { cwd })) console.log('found', file);
  console.log(await promisify(fs.glob)('src/*', { cwd }));
  await new Promise((done) => {
    console.log('returns', fs.glob('src/*.js', { cwd }, function (...args) { console.log(args, this === undefined || this === globalThis); done(); }));
    console.log('after the call');
  });
  await new Promise((done) => fs.glob('p/*.txt', (error, files) => { console.log(error, files); done(); }));
  fs.glob('*', { cwd }, () => { throw new Error('from the callback'); });
  await new Promise((done) => setTimeout(done, 50));
})();
`,
};

export default c;
