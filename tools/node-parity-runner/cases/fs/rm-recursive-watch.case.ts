import type { ParityCase } from '../../src/types.ts';

/**
 * Watchers of a tree a recursive remove takes, in the same process, for each async form and `rmSync`:
 * `fs.watch` on its parent and on the tree, `fs.watchFile` on a file inside — the events each reports
 * (name and kind; the set, as polling and inotify order a directory's entries differently). The tree's
 * own watcher's `rename` of its own name (Node: `IN_DELETE_SELF`) is left out: main reports none — its
 * difference, owner: manager npm.
 *
 * Before the remove the program only gained lines (#2348): the 300 ms of polls that find nothing stay.
 * One pool thread (rifty does not read the variable), as `watchfile-edit-before-first-poll`: a missing
 * file's zeroed call comes after the watched file's first stat, its base (a loaded Node took the base
 * after the remove: `0>0 0`), and no poll's stat meets an async form's unlink on another thread (the
 * file at nlink 0: `1>1 0` before `1>0 0`). `rmSync` unlinks on the main thread, a poll's stat may
 * already be in the pool: rare, not gone. Node v24.16.0: 5 of 3000 with a poll made due at the remove;
 * 40 at once under CPUQuota=30%, 1 of 2000 with the 300 ms before `watchFile`, 0 of 2000 as here. Node's
 * line alone, `rmSync` alone, is read without it (`nodeDeclared`).
 * The watchers close 800 ms after the remove, not before `watchFile` reports the file gone (a loaded
 * Node ran the timer first: no file event); a product that never reports it reds by timeout.
 */
export default {
  cwd: '/project',
  drainCapMs: 30_000,
  stdin: [],
  code: `
    process.env.UV_THREADPOOL_SIZE = '1';
    const fs = require('fs');
    process.removeAllListeners('warning'); process.on('warning', () => {});
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const cb = (f) => new Promise((res, rej) => f((e) => (e ? rej(e) : res())));
    const FORMS = {
      rmSync: async (p) => fs.rmSync(p, { recursive: true, force: true }),
      rm: (p) => cb((d) => fs.rm(p, { recursive: true, force: true }, d)),
      'promises.rm': (p) => fs.promises.rm(p, { recursive: true }),
      rmdir: (p) => cb((d) => fs.rmdir(p, { recursive: true }, d)),
    };
    (async () => {
      for (const [name, remove] of Object.entries(FORMS)) {
        fs.mkdirSync('p/x/b', { recursive: true });
        fs.writeFileSync('p/x/a', 'A');
        fs.writeFileSync('p/x/b/c', 'C');
        fs.writeFileSync('p/keep', 'K');
        const seen = { parent: new Set(), tree: new Set(), file: [] };
        const parent = fs.watch('p', (e, f) => seen.parent.add(e + ':' + f));
        const tree = fs.watch('p/x', (e, f) => f !== 'x' && seen.tree.add(e + ':' + f));
        tree.on('error', (e) => seen.tree.add('error:' + e.code));
        fs.watchFile('p/x/a', { interval: 50 }, (cur, prev) => seen.file.push(prev.size + '>' + cur.size + ' ' + cur.nlink));
        await sleep(300);
        const gone = new Promise((resolve) => fs.watchFile('p/x/a', (cur) => cur.mtimeMs === 0 && resolve()));
        await new Promise((resolve) => fs.watchFile('p/missing', { interval: 50 }, resolve));
        fs.unwatchFile('p/missing');
        await remove('p/x');
        await Promise.all([sleep(800), gone]);
        parent.close();
        tree.close();
        fs.unwatchFile('p/x/a');
        console.log(name, [...seen.parent].sort().join(), '|', [...seen.tree].sort().join(), '|', seen.file.join(), '|', fs.readdirSync('p').join());
        fs.rmSync('p', { recursive: true });
      }
    })();
  `,
  // Node's race (above), never rifty's: another form's `1>1 0`, or one not followed by `1>0 0`, reds.
  nodeDeclared: (stdout) => stdout.replace(/^(rmSync .* \| )1>1 0,(?=1>0 0 \| )/m, '$1'),
} satisfies ParityCase;
