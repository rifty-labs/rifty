import type { ParityCase } from '../../src/types.ts';

/**
 * Watchers of a tree a recursive remove takes, in the same process, for each async form and `rmSync`:
 * `fs.watch` on its parent and on the tree, `fs.watchFile` on a file inside — the events each reports
 * (name and kind; the set, as polling and inotify order a directory's entries differently). The tree's
 * own watcher's `rename` of its own name (Node: `IN_DELETE_SELF`) is left out: main reports none — its
 * difference, owner: manager npm.
 *
 * One pool thread (rifty does not read the variable), as `watchfile-edit-before-first-poll` (#2348):
 * Node's first stat of the file is its base, taken before the zeroed call of a missing file watched
 * after it (a 300 ms wait let a loaded Node take it after the remove: `0>0 0`), and no poll's stat
 * meets an async form's unlink on another thread (the file at nlink 0: `1>1 0` before `1>0 0`).
 * `rmSync` unlinks on the main thread, a poll's stat may already be in the pool: no arming removes that
 * race. Node v24.16.0, 40 at once: 1 of 2000 runs under CPUQuota=30%, 0 of 2000 under 15% (the async
 * forms: 0 and 0). Node's line alone, `rmSync` alone, is read without it (`nodeDeclared`).
 * The 300 ms let rifty's `fs.watch` poll find nothing once before the remove; no answer waits on them.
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
        await sleep(300);
        let gone;
        const removed = new Promise((resolve) => (gone = resolve));
        fs.watchFile('p/x/a', { interval: 50 }, (cur, prev) => {
          seen.file.push(prev.size + '>' + cur.size + ' ' + cur.nlink);
          if (cur.mtimeMs === 0) gone();
        });
        await new Promise((resolve) => fs.watchFile('p/missing', { interval: 50 }, resolve));
        fs.unwatchFile('p/missing');
        await remove('p/x');
        await Promise.all([sleep(800), removed]);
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
