import type { ParityCase } from '../../src/types.ts';

// A directory's mtime moves with its entries (created, removed, renamed), not with a write to a
// file it has: what `find -type d -mtime` and mtime caches read.
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    fs.mkdirSync('d/sub', { recursive: true });
    fs.mkdirSync('other');
    fs.writeFileSync('d/f', '1');
    const moved = {};
    const check = (name, change) => {
      for (const dir of ['d', 'other', 'd/sub']) fs.utimesSync(dir, 5, 5);
      change();
      moved[name] = ['d', 'other', 'd/sub'].filter((dir) => fs.statSync(dir).mtimeMs !== 5000);
    };
    check('overwrite', () => fs.writeFileSync('d/f', '2'));
    check('append', () => fs.appendFileSync('d/f', '3'));
    check('create', () => fs.writeFileSync('d/g', '1'));
    check('mkdir', () => fs.mkdirSync('d/sub/x'));
    check('mkdir again', () => fs.mkdirSync('d/sub/x', { recursive: true }));
    check('symlink', () => fs.symlinkSync('f', 'd/link'));
    check('copy', () => fs.copyFileSync('d/f', 'other/f'));
    check('copy over', () => fs.copyFileSync('d/f', 'other/f'));
    check('rename', () => fs.renameSync('d/g', 'other/g'));
    check('rename over', () => fs.renameSync('d/f', 'other/g'));
    check('unlink', () => fs.unlinkSync('other/f'));
    check('rmdir', () => fs.rmdirSync('d/sub/x'));
    fs.mkdirSync('fresh');
    moved.fresh = Math.abs(Date.now() - fs.statSync('fresh').mtimeMs) < 60000;
    console.log(JSON.stringify(moved));
  `,
};

export default c;
