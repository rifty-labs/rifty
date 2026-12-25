import type { ParityCase } from '../../src/types.ts';

/** A program's own `fs.readdirSync` and `fs.promises.stat`, there before its first glob, are the ones the walk calls. */
const c: ParityCase = {
  code: `
const fs = require('node:fs');
const path = require('node:path');
fs.mkdirSync('d'); fs.writeFileSync('d/a', '');
const { readdirSync, promises } = fs;
const { lstat } = promises;
fs.readdirSync = (...args) => { console.log('readdirSync', path.basename(args[0]), JSON.stringify(args[1])); return readdirSync(...args); };
promises.lstat = (...args) => { console.log('lstat', path.basename(args[0])); return lstat(...args); };
(async () => {
  console.log(fs.globSync('*', { cwd: 'd' }));
  for await (const file of promises.glob('a', { cwd: 'd' })) console.log(file);
  fs.readdirSync = readdirSync;
  promises.lstat = lstat;
})();
`,
};

export default c;
