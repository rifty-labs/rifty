import type { ParityCase } from '../../src/types.ts';

/**
 * Watchers of a tree a recursive remove takes, in the same process, for each async form and `rmSync`:
 * `fs.watch` on its parent and on the tree, `fs.watchFile` on a file inside — the events each reports
 * (name and kind; the set, as polling and inotify order a directory's entries differently). The tree's
 * own watcher's `rename` of its own name (Node: `IN_DELETE_SELF`) is left out: main reports none — its
 * difference, owner: manager npm.
 *
 * `watchFile`'s base is its first stat, which Node takes later, on the thread pool: the file's times
 * move until a poll reports the last move, then the tree is watched (a fixed wait let a loaded Node
 * take the base after the remove: `0>0 0`, #2348). The watchers close 800 ms after the remove, not
 * before `watchFile` reports the file gone (a loaded Node ran the timer first: no file event). A
 * product that never reports it fails by timeout. A poll's stat racing the unlink may see the file at
 * nlink 0 (`1>1 0` before `1>0 0`): Node's race, the browser rows' `nodeInvariant`.
 */
export default {
  cwd: '/project',
  drainCapMs: 30_000,
  stdin: [],
  code: `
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
        let moved = 0;
        let reported = 0;
        let wake = () => {};
        let gone;
        const removed = new Promise((resolve) => (gone = resolve));
        fs.watchFile('p/x/a', { interval: 50 }, (cur, prev) => {
          if (moved > 0 && reported === moved) {
            seen.file.push(prev.size + '>' + cur.size + ' ' + cur.nlink);
            if (cur.mtimeMs === 0) gone();
            return;
          }
          reported = cur.mtimeMs / 1000;
          wake();
        });
        while (reported === 0) await fs.promises.utimes('p/x/a', ++moved, moved);
        while (reported !== moved) await new Promise((resolve) => (wake = resolve));
        const parent = fs.watch('p', (e, f) => seen.parent.add(e + ':' + f));
        const tree = fs.watch('p/x', (e, f) => f !== 'x' && seen.tree.add(e + ':' + f));
        tree.on('error', (e) => seen.tree.add('error:' + e.code));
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
} satisfies ParityCase;
