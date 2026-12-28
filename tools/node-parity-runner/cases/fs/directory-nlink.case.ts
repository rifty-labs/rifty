import type { ParityCase } from '../../src/types.ts';

export default {
  cwd: '/project',
  stdin: [],
  code: `
    const fs = require('node:fs');
    fs.mkdirSync('a/src/sub', { recursive: true });
    fs.mkdirSync('b/dst', { recursive: true });
    fs.symlinkSync('src', 'a/link');
    fs.writeFileSync('a/file', '');
    const moved = fs.openSync('a/src', 'r');
    const replaced = fs.openSync('b/dst', 'r');
    function check(action) {
      let result = 'ok';
      try { action(); } catch (e) { result = e.code; }
      console.log(result, fs.statSync('a').nlink, fs.lstatSync('b').nlink,
        fs.fstatSync(moved).nlink, fs.fstatSync(replaced).nlink);
    }
    check(() => fs.mkdirSync('a/src/sub', { recursive: true }));
    check(() => fs.renameSync('b/dst', 'a/src'));
    check(() => fs.renameSync('a/file', 'b/dst'));
    check(() => fs.renameSync('a/src', 'a/file'));
    check(() => fs.rmdirSync('a/src'));
    check(() => fs.renameSync('a/src', 'b/dst'));
    check(() => fs.mkdirSync('b/dst/another'));
    check(() => fs.renameSync('b/dst', 'a/new'));
    check(() => fs.mkdirSync('a/empty'));
    check(() => fs.renameSync('a/new', 'a/empty'));
    check(() => fs.rmSync('a/empty', { recursive: true }));
    fs.closeSync(moved);
    fs.closeSync(replaced);
  `,
} satisfies ParityCase;
