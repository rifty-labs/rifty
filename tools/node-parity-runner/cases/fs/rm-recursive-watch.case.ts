import type { ParityCase } from '../../src/types.ts';

/**
 * Watchers of a tree a recursive remove takes, in the same process, for each async form and `rmSync`:
 * `fs.watch` on its parent and on the tree, `fs.watchFile` on a file inside — the events each reports
 * (name and kind; the set, as polling and inotify order a directory's entries differently). The tree's
 * own watcher's `rename` of its own name (Node: `IN_DELETE_SELF`) is left out: main reports none — its
 * difference, owner: manager npm.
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
        const parent = fs.watch('p', (e, f) => seen.parent.add(e + ':' + f));
        const tree = fs.watch('p/x', (e, f) => f !== 'x' && seen.tree.add(e + ':' + f));
        tree.on('error', (e) => seen.tree.add('error:' + e.code));
        fs.watchFile('p/x/a', { interval: 50 }, (cur, prev) => seen.file.push(prev.size + '>' + cur.size + ' ' + cur.nlink));
        await sleep(300);
        await remove('p/x');
        await sleep(800);
        parent.close();
        tree.close();
        fs.unwatchFile('p/x/a');
        console.log(name, [...seen.parent].sort().join(), '|', [...seen.tree].sort().join(), '|', seen.file.join(), '|', fs.readdirSync('p').join());
        fs.rmSync('p', { recursive: true });
      }
    })();
  `,
} satisfies ParityCase;
