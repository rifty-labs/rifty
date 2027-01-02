/**
 * Contract: the starter initial commit runs at every Playground open. It commits only the states a
 * starter leaves (no repository yet, or an open that ended before its commit landed). A branch
 * whose ref is missing or broken, or a broken HEAD, beside commits of the user's own is left as it
 * is: no commit, no index rebuilt (git 2.53 commits nothing by itself; on a broken ref it says
 * `your current branch appears to be broken`). States: review of #2353 (H61).
 */
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { Shell } from '@riftydev/shell';
import { type FsSync, type Vfs, asyncVfs, dirname, syncMirror } from '@riftydev/vfs';
import { createMemoryFs, installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { ensureStarterInitialCommit } from './git-initial-baseline.ts';

const encoder = new TextEncoder();
const FILES = {
  '.gitignore': 'node_modules/\n',
  'package.json': '{"name":"starter","private":true}\n',
  'src/main.js': 'console.log("baseline");\n',
};

async function seed(vfs: Vfs, root: string): Promise<void> {
  for (const [path, content] of Object.entries(FILES)) {
    await vfs.mkdir(dirname(`${root}/${path}`), { recursive: true });
    await vfs.writeFile(`${root}/${path}`, content);
  }
}

/** Every entry under `dir`, bytes included: what the starter may not touch. */
function snapshot(fs: FsSync, dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string): void => {
    for (const entry of fs.readdirSync(path)) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory) {
        out[child] = 'dir';
        walk(child);
      } else out[child] = Buffer.from(fs.readFileBytesSync(child)).toString('base64');
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

async function run(sh: Shell, line: string): Promise<void> {
  const result = await sh.run(line);
  if (result.exitCode !== 0) throw new Error(`${line}: ${result.stderr}`);
}

/** The starter commit, two commits of the user's and a staged file. */
async function withHistory() {
  const { vfs, fsSync } = createMemoryFs();
  const root = '/history';
  await seed(vfs, root);
  await ensureStarterInitialCommit(fsSync, root);
  const sh = new Shell({ cwd: root, fileSystem: fsSync });
  for (const line of [
    'git config user.name U',
    'git config user.email u@x',
    'echo one >> src/main.js',
    'git commit -am one',
    'echo two >> src/main.js',
    'git commit -am two',
    'echo staged > staged.txt',
    'git add staged.txt',
  ])
    await run(sh, line);
  const git = makeGit({ fs: vfsToGitFs(fsSync), dir: root });
  return { fsSync, root, sh, git, tip: await git.resolveRef('HEAD') };
}

type Fs = FsSync;
const rm = (fs: Fs, path: string) => fs.rmSync(path, { recursive: true, force: true });
const put = (fs: Fs, path: string, text: string) => {
  rm(fs, path);
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, encoder.encode(text));
};
const objectAt = (git: string, oid: string) => `${git}/objects/${oid.slice(0, 2)}/${oid.slice(2)}`;
/** What `git init --separate-git-dir` leaves. */
const separate = (fs: Fs, git: string) => {
  fs.renameSync(git, `${dirname(git)}/repository`);
  put(fs, git, `gitdir: ${dirname(git)}/repository\n`);
};
const link = (fs: Fs, path: string, target: string) => {
  rm(fs, path);
  fs.symlinkSync(target, path);
};
/** {@link snapshot} where a link is its target's name. */
const entries = (fs: Fs, dir: string): string[] =>
  fs.readdirSync(dir).flatMap(({ name }) => {
    const path = `${dir}/${name}`;
    const stat = fs.lstatSync(path);
    if (stat.isDirectory) return [path, ...entries(fs, path)];
    const held = stat.isSymbolicLink
      ? fs.readlinkSync(path)
      : Buffer.from(fs.readFileBytesSync(path)).toString('base64');
    return [`${path} ${held}`];
  });
const MISSING = 'a'.repeat(40);
const packed = (tip: string) =>
  `# pack-refs with: peeled fully-peeled sorted \n${tip} refs/heads/main\n`;

/** [state, spoil(.git, tip)]: every row keeps commits of the user's. */
const STATES: readonly (readonly [string, (fs: Fs, git: string, tip: string) => void])[] = [
  ['an intact repository (control)', () => {}],
  ['ref main: garbage', (fs, g) => put(fs, `${g}/refs/heads/main`, 'garbage\n')],
  ['ref main: empty file', (fs, g) => put(fs, `${g}/refs/heads/main`, '')],
  ['ref main: oid cut at 20', (fs, g, t) => put(fs, `${g}/refs/heads/main`, `${t.slice(0, 20)}\n`)],
  ['ref main: 40 zeros', (fs, g) => put(fs, `${g}/refs/heads/main`, `${'0'.repeat(40)}\n`)],
  [
    'ref main: a directory',
    (fs, g) => {
      rm(fs, `${g}/refs/heads/main`);
      fs.mkdirSync(`${g}/refs/heads/main`, {});
    },
  ],
  ['ref main: removed', (fs, g) => rm(fs, `${g}/refs/heads/main`)],
  ['ref main: oid of a missing object', (fs, g) => put(fs, `${g}/refs/heads/main`, `${MISSING}\n`)],
  [
    'ref only in packed-refs',
    (fs, g, t) => {
      rm(fs, `${g}/refs/heads/main`);
      put(fs, `${g}/packed-refs`, packed(t));
    },
  ],
  [
    'loose ref empty, packed-refs intact',
    (fs, g, t) => {
      put(fs, `${g}/refs/heads/main`, '');
      put(fs, `${g}/packed-refs`, packed(t));
    },
  ],
  [
    'packed-refs garbage, no loose ref',
    (fs, g) => {
      rm(fs, `${g}/refs/heads/main`);
      put(fs, `${g}/packed-refs`, 'garbage\n');
    },
  ],
  ['detached HEAD on a commit', (fs, g, t) => put(fs, `${g}/HEAD`, `${t}\n`)],
  ['detached HEAD on a missing object', (fs, g) => put(fs, `${g}/HEAD`, `${MISSING}\n`)],
  ['HEAD: garbage', (fs, g) => put(fs, `${g}/HEAD`, 'garbage\n')],
  ['HEAD: empty file', (fs, g) => put(fs, `${g}/HEAD`, '')],
  [
    'HEAD: a directory',
    (fs, g) => {
      rm(fs, `${g}/HEAD`);
      fs.mkdirSync(`${g}/HEAD`, {});
    },
  ],
  ['HEAD: removed', (fs, g) => rm(fs, `${g}/HEAD`)],
  [
    'HEAD on branch work, intact',
    (fs, g, t) => {
      put(fs, `${g}/refs/heads/work`, `${t}\n`);
      put(fs, `${g}/HEAD`, 'ref: refs/heads/work\n');
    },
  ],
  [
    'HEAD on branch work, garbage',
    (fs, g) => {
      put(fs, `${g}/refs/heads/work`, 'garbage\n');
      put(fs, `${g}/HEAD`, 'ref: refs/heads/work\n');
    },
  ],
  ['HEAD on a branch without commits', (fs, g) => put(fs, `${g}/HEAD`, 'ref: refs/heads/fresh\n')],
  ['refs directory removed', (fs, g) => rm(fs, `${g}/refs`)],
  ['objects directory removed', (fs, g) => rm(fs, `${g}/objects`)],
  ['.git a file naming the repository', (fs, g) => separate(fs, g)],
  [
    '.git a file, the branch ref removed',
    (fs, g) => {
      rm(fs, `${g}/refs/heads/main`);
      separate(fs, g);
    },
  ],
  [
    'ref removed, its commit cut short',
    (fs, g, t) => {
      rm(fs, `${g}/refs/heads/main`);
      const cut = fs.readFileBytesSync(objectAt(g, t)).slice(0, 20);
      fs.writeFileSync(objectAt(g, t), cut);
    },
  ],
  [
    'ref removed, every object in an alternate',
    (fs, g) => {
      rm(fs, `${g}/refs/heads/main`);
      fs.renameSync(`${g}/objects`, `${dirname(g)}/alternate`);
      put(fs, `${g}/objects/info/alternates`, `${dirname(g)}/alternate\n`);
    },
  ],
];

describe('the starter commit leaves a repository with commits of the user as it is', () => {
  it.each(STATES)(
    '%s: no commit, HEAD, refs, index and objects unchanged',
    async (_state, spoil) => {
      const { fsSync, root, tip } = await withHistory();
      spoil(fsSync, `${root}/.git`, tip);
      const before = snapshot(fsSync, root);
      await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toBeNull();
      expect(snapshot(fsSync, root)).toEqual(before);
    },
  );

  // git 2.53 `gc`: every object in one pack, no loose object.
  it.each([
    ['in packed-refs', true],
    ['missing', false],
  ] as const)(
    'all objects packed, branch ref %s: no commit, .git unchanged',
    async (_state, keepRef) => {
      const { vfs, fsSync } = createMemoryFs();
      const root = '/packed';
      await vfs.mkdir(root, { recursive: true });
      await vfs.writeFile(`${root}/a.txt`, 'one\ntwo\n');
      await makeGit({ fs: vfsToGitFs(fsSync), dir: root }).init();
      for (const [name, base64] of Object.entries(PACKED))
        fsSync.writeFileSync(`${root}/.git/objects/pack/${name}`, Buffer.from(base64, 'base64'));
      if (keepRef) put(fsSync, `${root}/.git/packed-refs`, packed(PACKED_TIP));
      const before = snapshot(fsSync, `${root}/.git`);
      await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toBeNull();
      expect(snapshot(fsSync, `${root}/.git`)).toEqual(before);
    },
  );

  // An open that ended early leaves no ref, and every object whole.
  it.each<readonly [string, (fs: Fs, git: string, tip: string) => void]>([
    ['branch ref garbage', (fs, g) => put(fs, `${g}/refs/heads/main`, 'garbage\n')],
    ['HEAD garbage', (fs, g) => put(fs, `${g}/HEAD`, 'garbage\n')],
    ['HEAD removed', (fs, g) => rm(fs, `${g}/HEAD`)],
    [
      'HEAD and config removed',
      (fs, g) => {
        rm(fs, `${g}/HEAD`);
        rm(fs, `${g}/config`);
      },
    ],
    ...(
      [
        ['garbage', 'garbage\n'],
        ['empty', ''],
        ['on a tag', 'ref: refs/tags/v1\n'],
      ] as const
    ).map(
      ([what, text]) =>
        [
          `ref removed, HEAD ${what}`,
          (fs: Fs, g: string) => {
            rm(fs, `${g}/refs/heads/main`);
            put(fs, `${g}/HEAD`, text);
          },
        ] as const,
    ),
    ['refs a file', (fs, g) => put(fs, `${g}/refs`, 'x')],
    ['refs/heads a file', (fs, g) => put(fs, `${g}/refs/heads`, 'x')],
    [
      'ref removed, a file beside the objects',
      (fs, g) => {
        rm(fs, `${g}/refs/heads/main`);
        put(fs, `${g}/objects/stray`, 'x');
      },
    ],
    [
      'HEAD on a branch without commits, main there',
      (fs, g) => put(fs, `${g}/HEAD`, 'ref: refs/heads/fresh\n'),
    ],
    [
      'packed-refs garbage, no loose ref',
      (fs, g) => {
        rm(fs, `${g}/refs/heads/main`);
        put(fs, `${g}/packed-refs`, 'garbage\n');
      },
    ],
    [
      'ref removed, an empty object',
      (fs, g, tip) => {
        rm(fs, `${g}/refs/heads/main`);
        fs.writeFileSync(objectAt(g, tip), new Uint8Array());
      },
    ],
  ])('only the starter commit, %s: no commit, .git unchanged', async (_state, spoil) => {
    const { vfs, fsSync } = createMemoryFs();
    const root = '/starter-broken';
    await seed(vfs, root);
    const tip = await ensureStarterInitialCommit(fsSync, root);
    await vfs.writeFile(`${root}/src/main.js`, 'console.log("edited");\n');
    spoil(fsSync, `${root}/.git`, String(tip));
    const before = snapshot(fsSync, `${root}/.git`);
    await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toBeNull();
    expect(snapshot(fsSync, `${root}/.git`)).toEqual(before);
  });

  // The realm's tree, which follows links as the owner's does.
  it.each<readonly [string, (fs: Fs, git: string) => void]>([
    ['HEAD a link to nothing', (fs, g) => link(fs, `${g}/HEAD`, 'nope')],
    ['HEAD a link to itself', (fs, g) => link(fs, `${g}/HEAD`, 'HEAD')],
    [
      'HEAD a link to itself, ref removed',
      (fs, g) => {
        rm(fs, `${g}/refs/heads/main`);
        link(fs, `${g}/HEAD`, 'HEAD');
      },
    ],
    ['.git a link to itself', (fs, g) => link(fs, g, '.git')],
    ['branch ref a link to nothing', (fs, g) => link(fs, `${g}/refs/heads/main`, 'nope')],
    [
      'ref removed, objects a file',
      (fs, g) => {
        rm(fs, `${g}/refs/heads/main`);
        put(fs, `${g}/objects`, 'x');
      },
    ],
    [
      'HEAD a link to nothing, ref removed',
      (fs, g) => {
        rm(fs, `${g}/refs/heads/main`);
        link(fs, `${g}/HEAD`, 'nope');
      },
    ],
  ])('only the starter commit, %s: no commit, .git unchanged', async (_state, spoil) => {
    installMemoryFs();
    try {
      const fsSync = syncMirror();
      const root = '/linked';
      await seed(asyncVfs() as Vfs, root);
      await ensureStarterInitialCommit(fsSync, root);
      spoil(fsSync, `${root}/.git`);
      const before = entries(fsSync, root);
      await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toBeNull();
      expect(entries(fsSync, root)).toEqual(before);
    } finally {
      resetSyncMirror();
    }
  });

  it('an open of a repository with history lists no object', async () => {
    const { fsSync, root } = await withHistory();
    const listed: string[] = [];
    const counting = new Proxy(fsSync, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (prop === 'readdirSync' && String(args[0]).includes('/.git/objects'))
            listed.push(String(args[0]));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await expect(ensureStarterInitialCommit(counting, root)).resolves.toBeNull();
    expect(listed).toEqual([]);
  });
});

// Declared (docs/public/compat/git.md): states a starter may have left are committed, as on main.
describe('declared: an unborn branch with no commit of the user is committed as a starter', () => {
  it('only the starter commit in the objects, ref removed: a new root of the working tree', async () => {
    const { vfs, fsSync } = createMemoryFs();
    const root = '/starter-only';
    await seed(vfs, root);
    const first = await ensureStarterInitialCommit(fsSync, root);
    await vfs.writeFile(`${root}/src/main.js`, 'console.log("edited");\n');
    rm(fsSync, `${root}/.git/refs/heads/main`);
    const second = await ensureStarterInitialCommit(fsSync, root);
    expect(second).toMatch(/^[0-9a-f]{40}$/u);
    expect(second).not.toBe(first);
    const git = makeGit({ fs: vfsToGitFs(fsSync), dir: root });
    const main = await git.show(`${String(second)}:src/main.js`);
    expect(main.type === 'blob' && new TextDecoder().decode(main.content)).toBe(
      'console.log("edited");\n',
    );
    expect((await git.log()).map((commit) => commit.message.trim())).toEqual(['Initial commit']);
  });

  it("a commit of the user equal to the starter's (rifty's default identity), ref removed: a new root", async () => {
    const { vfs, fsSync } = createMemoryFs();
    const root = '/user-initial-commit';
    await seed(vfs, root);
    const sh = new Shell({ cwd: root, fileSystem: fsSync });
    for (const line of ['git init', 'git add .', 'git commit -m "Initial commit"'])
      await run(sh, line);
    const git = makeGit({ fs: vfsToGitFs(fsSync), dir: root });
    const own = await git.resolveRef('HEAD');
    await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toBeNull();
    await vfs.writeFile(`${root}/src/main.js`, 'console.log("edited");\n');
    rm(fsSync, `${root}/.git/refs/heads/main`);
    const second = await ensureStarterInitialCommit(fsSync, root);
    expect(second).not.toBe(own);
    expect((await git.log()).map((commit) => commit.oid)).toEqual([second]);
    expect((await git.show(own)).type).toBe('commit');
  });

  it('a repository the user made with no commit: the starter commits every file, the staged selection is rebuilt', async () => {
    const { vfs, fsSync } = createMemoryFs();
    const root = '/user-init';
    await seed(vfs, root);
    const sh = new Shell({ cwd: root, fileSystem: fsSync });
    await run(sh, 'git init');
    await run(sh, 'git add package.json');
    await expect(ensureStarterInitialCommit(fsSync, root)).resolves.toMatch(/^[0-9a-f]{40}$/u);
    const git = makeGit({ fs: vfsToGitFs(fsSync), dir: root });
    const [commit] = await git.log();
    const tree = commit === undefined ? undefined : await git.show(commit.tree);
    expect(tree?.type === 'tree' && tree.entries.map((entry) => entry.path).sort()).toEqual([
      '.gitignore',
      'package.json',
      'src',
    ]);
  });
});
/** git 2.53 `gc` of two commits (a.txt "one", then "two"), author U <u@x>; tip d2876ba49e317f479f305c50aac5cb09bd2b2942. */
const PACKED = {
  'pack-ab085ad01444fdc3c3076475a3a80de21fd403f9.idx':
    '/3RPYwAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAIAAAACAAAAAgAAAAIAAAACAAAAAgAAAAIAAAACAAAAAgAAAAIAAAACAAAAAgAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAADAAAAAwAAAAMAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAFAAAABQAAAAUAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGAAAABgAAAAYAAAAGIOUKB/7/r+dpm/OP9AJ6YG9AbqpWJqvw9y5Y16FTNoulfbTGc8DhcWIYqqX8Glj1syy+5VvAywlUAieHgU9KQiknuC9fikP4+rbTg545g/Kuwnb5RT8JDPPkq5RF25WfOlwj5NKHa6SeMX9HnzBcUKrFywm9KylCtP5zCjKtIdXSqeohRNFS/hlSkKzNUBHxAAABKgAAAVYAAAD+AAAA7QAAAI0AAAAMqwha0BRE/cPDB2R1o6gN4h/UA/lBBg/Xu8CebX6tcgN4paYyH6JaTw==',
  'pack-ab085ad01444fdc3c3076475a3a80de21fd403f9.pack':
    'UEFDSwAAAAIAAAAGlgp4nH2KOQ4CMQwA+7wiPY1zeBNLCPEJHuAYW1AsQVFWy/NhP8AUU4xmDlW/xFCZGU0CYzVsKUpTRWwC0oAwQ4ylFvfmoa/pWSWWxShjMiAQS5q5Uc54b4RkiVHirzne5qMPf/Pn7fq5+FDgIAD402EnfV2fc+qfxc29uy97vi1Zlgd4nCspSk1VMDJINTVINDBPS01LS0xLNTeztExKM7ZISzMxMDJPNDMwAzLMUhMTuRJLSzLyixRCFWxKHSrsFAzNDaBAQdvA0MCAKzk/NzezpCQVjxKu/LxULgDeYB/SOHicy89L5Sopz+cCAA0vArGhAnicMzQwMDMxUUjUK6koYWj093LSVN+hH9/l/OPXtsvN8yybPwEAr3MNSKECeJwzNDAwMzFRSNQrqShhCFNb/eG7XsT1hcFm3UtrtxwrPvCwEADF4w6ANHicy89L5QIAA94BTasIWtAURP3DwwdkdaOoDeIf1AP5',
} as const;
const PACKED_TIP = 'd2876ba49e317f479f305c50aac5cb09bd2b2942';
