/**
 * Generated calls at installed trees, in three axes. What: every `FsSync` mutator × every path of `PATHS` (two-path calls
 * × every pair), shell commands × sources × targets, pairs of those. Each runs in a fresh world:
 * the project terminal's namespace over the owner (COI), its guard the package FIFO. Trees rifty's
 * install command made, so the queue knows their projects: the project, a nested project, one whose
 * tree holds only the record, a package installed inside `node_modules`; beside them links to each, a
 * workspace link, `/tmp` (another mount). When: the same asked while an install runs
 * (`besideInstall`). Who: npm and pnpm, which install past rifty's installer, cut after each of their
 * calls (`cutInstalls`).
 */
import * as nfs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/internal';
import { Shell } from '@riftydev/shell';
import { type FsSync, type VfsMutationIntent, guardVfsMutations } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { installArtifactIdentity } from '../../../packages/workbench/src/glue/install-artifact-identity.ts';
import { createInstallStampAuthority } from '../../../packages/workbench/src/glue/install-stamp-authority.ts';
import { createPackageMutationExecutor } from '../../../packages/workbench/src/glue/package-mutation-executor.ts';
import { createGuestLayout } from '../../../packages/workbench/src/workers/guest-layout.ts';
import { createOwnerVfsAuthorityComposition } from '../../../packages/workbench/src/workers/owner-vfs-authority.ts';
import { createPackageAcquisitionAuthority } from '../../../packages/workbench/src/workers/package-acquisition-authority.ts';
import { createProjectTerminalNamespace } from '../../../packages/workbench/src/workers/project-terminal-namespace.ts';
import sequences from './install-sequences.json' with { type: 'json' };

const OWNER = '/ws/project';
export const P = '/home/project';
const RECORD = '.rifty-install-stamp.json';
const PACKAGE_JSON = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const OTHER = '{"name":"app","dependencies":{"pkg":"2.0.0"}}\n';
/** The installed roots; `/bare` has a tree and no record. */
export const ROOTS = ['', '/sub', '/solo', '/node_modules/foo'] as const;
const NO_PACKAGES = {
  name: 'app',
  version: '1.0.0',
  lockfileVersion: 3,
  requires: true,
  packages: {},
} as const;
const NO_SUBSTITUTES = planShadowSubstitutionsFromLockfile(NO_PACKAGES);
const enc = new TextEncoder();
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();
const project = (root: string) => ({
  projectId: root,
  root,
  slug: root,
  identity: installArtifactIdentity,
});

interface Maker {
  dir(path: string): void;
  file(path: string, data: string): void;
  link(target: string, path: string): void;
}
function tree(make: Maker, root: string, version: string, empty = false) {
  make.dir(`${root}/node_modules`);
  make.file(`${root}/package.json`, version === '1' ? PACKAGE_JSON : OTHER);
  if (empty) return;
  make.dir(`${root}/node_modules/pkg`);
  make.file(`${root}/node_modules/pkg/index.js`, `code ${version}`);
}
/** All but the records: the same under Node and rifty. */
function seed(make: Maker, copies: boolean) {
  for (const root of [...ROOTS, '/bare']) tree(make, P + root, '1', root === '/solo');
  for (const dir of [`${P}/e`, `${P}/f`, `${P}/g`, '/tmp/td', '/tmp/e', '/tmp/nm/pkg'])
    make.dir(dir);
  make.file(`${P}/f/a.txt`, 'a');
  make.file(`${P}/h.txt`, 'h');
  make.file('/tmp/tf', 't');
  make.file('/tmp/td/a', 'a');
  make.file('/tmp/nm/pkg/index.js', 'code 2');
  for (const [target, path] of [
    ['node_modules', 'lnm'],
    ['sub', 'lsub'],
    ['sub/node_modules', 'lsnm'],
    ['nowhere', 'dang'],
    ['.', 'self'],
    ['../sub', 'node_modules/ws'],
    ['../package.json', 'node_modules/manifest'],
  ] as const)
    make.link(target, `${P}/${path}`);
  if (!copies) return;
  // Another version of each installed root, and the same one, in the project and on the other mount.
  for (const base of [P, '/tmp'])
    for (const version of ['1', '2']) {
      for (const root of ['sub', 'solo']) tree(make, `${base}/v${version}/${root}`, version);
      tree(make, `${base}/v${version}/nm/node_modules/foo`, version);
      // Copied onto the link of that name: written through it.
      make.file(
        `${base}/v${version}/nm/node_modules/manifest`,
        version === '1' ? PACKAGE_JSON : OTHER,
      );
    }
}

interface Reader {
  lstat(path: string): { isDirectory: boolean; isSymbolicLink?: boolean };
  list(path: string): string[];
  read(path: string): string;
  readlink(path: string): string;
}
/** Each root's package.json and tree, without records. */
function trees(from: Reader): string[] {
  const walk = (path: string): string => {
    if (path.endsWith(`/${RECORD}`)) return '';
    let stat: ReturnType<Reader['lstat']>;
    try {
      stat = from.lstat(path);
    } catch {
      return `${path} -\n`;
    }
    if (stat.isSymbolicLink) return `${path} -> ${from.readlink(path)}\n`;
    if (!stat.isDirectory) return `${path} ${JSON.stringify(from.read(path))}\n`;
    return `${path}/\n${from
      .list(path)
      .sort()
      .map((name) => walk(`${path}/${name}`))
      .join('')}`;
  };
  return ROOTS.map((root) => walk(`${P}${root}/package.json`) + walk(`${P}${root}/node_modules`));
}

/** What the guard was asked and which owner calls ran, over every world. */
export const seen = { kinds: new Set<string>(), methods: new Set<string>() };

function recording<T extends object>(target: T): T {
  return new Proxy(target, {
    get(_, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        seen.methods.add(String(name));
        return Reflect.apply(value, target, args) as unknown;
      };
    },
  });
}

/** An install of `OWNER` in hand: `placed` once its tree is there, `cut` if it ends before its end. */
interface RunningInstall {
  readonly cut: boolean;
  readonly started: () => void;
  readonly release: Promise<void>;
}
interface WorldOptions {
  /** With the copies the shell plans move. */
  readonly copies?: boolean;
  /** `/sub`'s install was of an earlier session: the queue does not know the project. */
  readonly subOfEarlierSession?: boolean;
  /** The project has no `node_modules`. */
  readonly bare?: boolean;
}

export async function createWorld({ copies, subOfEarlierSession, bare }: WorldOptions = {}) {
  const { vfs, fsSync } = createMemoryFs();
  const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'sweep',
    initialRoots: ['/'],
  });
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  owner.mkdirSync(OWNER, { recursive: true });
  let running: RunningInstall | undefined;
  const provenance = {
    resolution: 'metadata' as const,
    packages: [{ name: 'pkg', version: '1.0.0', sources: [] }],
  };
  const packages = createPackageAcquisitionAuthority({
    stamps,
    adapter: {
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
      // The trees are seeded; only one in hand writes its own.
      install: (_request, execution) =>
        execution.duringInstall(async (placed) => {
          if (running) {
            running.started();
            await running.release;
            owner.mkdirSync(`${OWNER}/node_modules/pkg`, { recursive: true });
            if (running.cut) throw new Error('cut');
            owner.writeFileSync(`${OWNER}/node_modules/pkg/index.js`, enc.encode('code 1'));
          }
          await placed();
          return {
            status: 'installed',
            packageJsonText: PACKAGE_JSON,
            shadowPlan: NO_SUBSTITUTES,
            result: {
              packages: [],
              lockfile: NO_PACKAGES,
              conflicts: [],
              provenance,
            },
          };
        }),
      readPackageLock: async () => null,
      reset: async () => {},
      switchProject: async () => {},
    },
  });
  const mutations = createPackageMutationExecutor({
    packages,
    fs: owner,
    assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
    activeProject: () => project(OWNER),
  });
  const { fileSystem: fs, mutationGuard: guard } = createProjectTerminalNamespace({
    layout: createGuestLayout(P, OWNER),
    fileSystem: recording(owner),
    mutationGuard: (intents, run) => {
      for (const { kind } of intents) seen.kinds.add(kind);
      return mutations.guardedMutationNow(intents, run);
    },
  });
  seed(
    {
      dir: (path) => fs.mkdirSync(path, { recursive: true }),
      file: (path, data) => fs.writeFileSync(path, enc.encode(data)),
      link: (target, path) => fs.symlinkSync(target, path),
    },
    copies === true,
  );
  if (bare) fs.rmSync(`${P}/node_modules`, { recursive: true });
  const statusOf = async (root: string) =>
    (await stamps.check({ root: OWNER + root, slug: OWNER + root })).status;
  const install = (root = '') =>
    packages.dispatch({ type: 'terminal-install', project: project(OWNER + root), argv: [] });
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const roots = bare ? ROOTS.filter((root) => !root.startsWith('/node_modules') && root) : ROOTS;
  for (const root of roots) {
    if (root !== '/sub' || !subOfEarlierSession) {
      await install(root);
      // The record is promoted behind the command's answer.
      while ((await statusOf(root)) !== 'trusted') await turn();
      continue;
    }
    const identity = project(OWNER + root);
    const { epoch } = await stamps.demote(identity);
    await stamps.promote({ ...identity, packageJsonText: PACKAGE_JSON }, { epoch, packages: 1 });
  }
  // `/g`: a directory that carries a copy of a record.
  const copy = [`${P}/sub/node_modules/${RECORD}`, `${P}/g/${RECORD}`] as const;
  await guardVfsMutations(guard, [{ kind: 'copy', sourcePath: copy[0], targetPath: copy[1] }], () =>
    fs.copyFileSync(...copy),
  );
  const reader: Reader = {
    lstat: (path) => fs.lstatSync(path),
    list: (path) => fs.readdirSync(path).map(({ name }) => name),
    read: (path) => text(fs.readFileBytesSync(path)),
    readlink: (path) => fs.readlinkSync(path),
  };
  return {
    fs,
    guard,
    trees: () => trees(reader),
    /** Each root's package.json is the one it was installed for. */
    manifests: () =>
      ROOTS.map((root) => {
        try {
          return reader.read(`${P}${root}/package.json`) === PACKAGE_JSON;
        } catch {
          return false;
        }
      }),
    trusted: async () =>
      (await Promise.all(ROOTS.map(statusOf))).map((status) => status === 'trusted'),
    /** Starts an install of the project; it stands before its first write until `finish`. */
    async startInstall(cut: boolean) {
      let started = () => {};
      let release = () => {};
      const begun = new Promise<void>((resolve) => {
        started = resolve;
      });
      running = {
        cut,
        started,
        release: new Promise((resolve) => {
          release = resolve;
        }),
      };
      const ended = install().then(
        () => {},
        () => {},
      );
      await begun;
      return {
        async finish() {
          release();
          await ended;
        },
      };
    },
    /** What was asked is done, the record promoted or not. */
    async settled() {
      await guardVfsMutations(guard, [{ kind: 'write', path: `${P}/settled` }], () => {});
      for (let i = 0; i < 5; i++) await turn();
    },
  };
}

export interface FsCall {
  readonly name: string;
  readonly paths: readonly string[];
  readonly intent: VfsMutationIntent;
  readonly rifty: (fs: FsSync) => void;
  /** None for the store's own `cp`, which is no `fs` call of Node's. */
  readonly node?: (at: (path: string) => string) => void;
}
const BOTH = { recursive: true } as const;
/** `T` by each one-path mutator. The no-recursive `rm` is the store's: `rmdir` of a directory. */
const ONE: readonly (readonly [
  VfsMutationIntent['kind'] & ('write' | 'mkdir' | 'rm' | 'utimes' | 'symlink' | 'chmod'),
  string,
  (fs: FsSync, path: string) => void,
  (path: string) => void,
])[] = [
  [
    'write',
    'writeFile',
    (fs, p) => fs.writeFileSync(p, enc.encode('W')),
    (p) => nfs.writeFileSync(p, 'W'),
  ],
  [
    'write',
    'append',
    (fs, p) => {
      fs.writeFileRangeSync(p, enc.encode('W'), null);
    },
    (p) => {
      const fd = nfs.openSync(p, 'r+');
      nfs.writeSync(fd, 'W', nfs.fstatSync(fd).size);
      nfs.closeSync(fd);
    },
  ],
  [
    'write',
    'open and write',
    (fs, p) => {
      fs.openFileSync(p).writeRangeSync(enc.encode('W'), 0);
    },
    (p) => {
      const fd = nfs.openSync(p, 'r+');
      nfs.writeSync(fd, 'W', 0);
      nfs.closeSync(fd);
    },
  ],
  ['mkdir', 'mkdir', (fs, p) => fs.mkdirSync(p, {}), (p) => nfs.mkdirSync(p)],
  ['mkdir', 'mkdir -p', (fs, p) => fs.mkdirSync(p, BOTH), (p) => void nfs.mkdirSync(p, BOTH)],
  [
    'rm',
    'rmdir or unlink',
    (fs, p) => fs.rmSync(p, {}),
    (p) => (nfs.lstatSync(p).isDirectory() ? nfs.rmdirSync(p) : nfs.unlinkSync(p)),
  ],
  ['rm', 'rm -r', (fs, p) => fs.rmSync(p, BOTH), (p) => nfs.rmSync(p, BOTH)],
  ['symlink', 'symlink', (fs, p) => fs.symlinkSync('zz', p), (p) => nfs.symlinkSync('zz', p)],
  ['utimes', 'utimes', (fs, p) => fs.utimes(p, 1e12, 1e12), (p) => nfs.utimesSync(p, 1e9, 1e9)],
  [
    'utimes',
    'lutimes',
    (fs, p) => fs.lutimesSync(p, 1e12, 1e12),
    (p) => nfs.lutimesSync(p, 1e9, 1e9),
  ],
  ['chmod', 'chmod', (fs, p) => fs.chmodSync(p, 0o755), (p) => nfs.chmodSync(p, 0o755)],
];
const TWO: readonly (readonly [
  'rename' | 'copy',
  string,
  (fs: FsSync, from: string, to: string) => void,
  ((from: string, to: string) => void)?,
])[] = [
  ['rename', 'rename', (fs, a, b) => fs.renameSync(a, b), (a, b) => nfs.renameSync(a, b)],
  ['copy', 'copyFile', (fs, a, b) => fs.copyFileSync(a, b), (a, b) => nfs.copyFileSync(a, b)],
  ['copy', 'cp', (fs, a, b) => fs.cpSync(a, b, BOTH)],
];
/** Every place a directory, a link to one, a file, nothing is; `slice` = enough for each rule. */
const SLICE = [
  '/node_modules',
  '/node_modules/foo',
  '/node_modules/pkg/index.js',
  '/sub',
  '/sub/package.json',
  '/solo/node_modules',
  '/e',
  '/f',
  '/g',
  '/h.txt',
  '/missing',
  '/h.txt/x',
].map((path) => P + path);
const PATHS = [
  ...SLICE,
  ...[
    '',
    '/node_modules/pkg',
    '/node_modules/new',
    '/node_modules/ws',
    '/node_modules/foo/node_modules',
    '/node_modules/foo/package.json',
    '/package.json',
    '/sub/node_modules',
    '/sub/new',
    '/solo',
    '/lnm',
    '/lsub',
    '/lsnm',
    '/dang',
    '/self',
    '/self/node_modules',
    '/lsub/node_modules',
    '/missing/x',
    '/f/inside',
    '/bare',
    '/bare/node_modules',
  ].map((path) => P + path),
  '/tmp',
  '/tmp/td',
  '/tmp/tf',
  '/tmp/new',
  '/tmp/nm',
  '/tmp/e',
  '/home',
];

export const fsCalls = (full: boolean) => fsCallsOver(full ? PATHS : SLICE);
function fsCallsOver(targets: readonly string[], sources = targets): FsCall[] {
  return targets.flatMap((to) => [
    ...ONE.map(
      ([kind, name, rifty, node]): FsCall => ({
        name: `${name} ${to}`,
        paths: [to],
        intent: { kind, path: to },
        rifty: (fs) => rifty(fs, to),
        node: (at) => node(at(to)),
      }),
    ),
    ...sources.flatMap((from) =>
      TWO.map(
        ([kind, name, rifty, node]): FsCall => ({
          name: `${name} ${from} ${to}`,
          paths: [from, to],
          intent: { kind, sourcePath: from, targetPath: to },
          rifty: (fs) => rifty(fs, from, to),
          ...(node && { node: (at: (path: string) => string) => node(at(from), at(to)) }),
        }),
      ),
    ),
  ]);
}

const places = ['.', 'sub', 'solo', 'sub/node_modules', 'solo/node_modules', 'node_modules'];
const from = (version: string, full: boolean) =>
  [P, '/tmp'].flatMap((base) =>
    ['sub', 'solo', 'nm/node_modules', ...(full ? ['sub/.', 'sub/node_modules'] : [])].map(
      (path) => `${base}/v${version}/${path}`,
    ),
  );
/** Shell plans: each command; another version copied in, then a copy of the first; `random` pairs. */
export function shellPlans(full: boolean): string[][] {
  const targets = full ? [...places, 'lsub', 'self', 'sub/package.json'] : places.slice(0, 4);
  const transfers = (version: string, commands: readonly string[]) =>
    from(version, full).flatMap((source) =>
      targets.flatMap((target) => commands.map((command) => `${command} ${source} ${target}`)),
    );
  const singles = [
    ...transfers('1', ['cp -r', 'mv']),
    ...transfers('2', ['cp -r', 'mv']),
    ...[...targets.slice(1), 'node_modules/foo'].flatMap((target) => [
      `mkdir ${target}`,
      `mkdir -p ${target}`,
      `touch ${target}`,
      `echo x > ${target}`,
      `rm -rf ${target}/*`,
      `mv ${target} /tmp/td`,
    ]),
    'mv /tmp/v2/sub/node_modules solo',
  ];
  const swaps = transfers('2', full ? ['cp -r', 'mv'] : ['cp -r']).flatMap((first) =>
    transfers('1', ['cp -r'])
      // The slice: back to the same place; the full run crosses them all.
      .filter((second) => full || first.replace('/v2/', '/v1/') === second)
      .map((second) => [first, second]),
  );
  let state = 12345;
  const pick = (): string => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return singles[Math.floor((state / 2 ** 32) * singles.length)] ?? '';
  };
  const random = Array.from({ length: full ? 6000 : 0 }, () => [pick(), pick()]);
  return [...singles.map((line) => [line]), ...swaps, ...random];
}

const codeOf = async (run: () => unknown): Promise<string> => {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

/** Node over the same files: its answer, and which roots' package.json or tree it changed. */
export async function onNode(
  call: FsCall,
): Promise<{ code: string; touched: boolean[] } | undefined> {
  const { node } = call;
  if (!node) return undefined;
  const base = nfs.mkdtempSync(join(tmpdir(), 'install-record-sweep-'));
  const at = (path: string) => base + path;
  try {
    seed(
      {
        dir: (path) => nfs.mkdirSync(at(path), BOTH),
        file: (path, data) => nfs.writeFileSync(at(path), data),
        link: (target, path) => nfs.symlinkSync(target, at(path)),
      },
      false,
    );
    // Node's tree has no record; the copy of one in `/g` is a file as any.
    nfs.writeFileSync(at(`${P}/g/${RECORD}`), '{}');
    const reader: Reader = {
      lstat: (path) => {
        const stat = nfs.lstatSync(at(path));
        return { isDirectory: stat.isDirectory(), isSymbolicLink: stat.isSymbolicLink() };
      },
      list: (path) => nfs.readdirSync(at(path)),
      read: (path) => nfs.readFileSync(at(path), 'utf8'),
      readlink: (path) => nfs.readlinkSync(at(path)),
    };
    const before = trees(reader);
    const code = await codeOf(() => node(at));
    const after = trees(reader);
    return { code, touched: before.map((tree, i) => tree !== after[i]) };
  } finally {
    nfs.rmSync(base, { recursive: true, force: true });
  }
}

export interface Outcome {
  /** The call's code, or each command's exit code with what it wrote to stderr. */
  readonly answer: string;
  readonly trusted: readonly boolean[];
  /** package.json or the tree of each root differs from before. */
  readonly touched: readonly boolean[];
  /** package.json was, after some step, not the installed one. */
  readonly swapped: readonly boolean[];
  readonly trees?: readonly string[];
}
export async function runFsCall(call: FsCall): Promise<Outcome> {
  const world = await createWorld();
  const before = world.trees();
  const answer = await codeOf(() =>
    guardVfsMutations(world.guard, [call.intent], () => call.rifty(world.fs)),
  );
  const after = world.trees();
  return {
    answer,
    trusted: await world.trusted(),
    touched: before.map((tree, i) => tree !== after[i]),
    swapped: world.manifests().map((same) => !same),
  };
}
/** `onStep` before each command; `changed[k][root]`: the k-th changed that root. */
export async function runShellPlan(
  plan: readonly string[],
  onStep: (step: number) => void = () => {},
): Promise<Outcome & { readonly changed: readonly (readonly boolean[])[] }> {
  const world = await createWorld({ copies: true });
  const before = world.trees();
  const shell = new Shell({ cwd: P, fileSystem: world.fs, mutationGuard: world.guard });
  const swapped = ROOTS.map(() => false);
  const answers: string[] = [];
  const changed: boolean[][] = [];
  let last = before;
  for (const [step, line] of plan.entries()) {
    onStep(step);
    const { exitCode, stderr } = await shell.run(line);
    answers.push(`exit ${exitCode} ${stderr.trim()}`.trim());
    for (const [i, same] of world.manifests().entries()) if (!same) swapped[i] = true;
    const now = world.trees();
    changed.push(now.map((tree, i) => tree !== last[i]));
    last = now;
  }
  return {
    answer: answers.join(' ; '),
    trusted: await world.trusted(),
    touched: before.map((tree, i) => tree !== last[i]),
    swapped,
    changed,
  };
}

/** When: a call asked in a second terminal while the project's first, next or cut install runs. */
export const INSTALLS = ['first', 'next', 'cut'] as const;
type Asked = FsCall | { readonly name: string; readonly line: string };
export function besideCalls(full: boolean): Asked[] {
  const tree = `${P}/node_modules`;
  const sources = [
    `${P}/e`,
    `${P}/f`,
    `${P}/h.txt`,
    `${P}/v2/sub/node_modules`,
    '/tmp/nm',
    '/tmp/tf',
  ];
  const at = [tree, P, `${tree}/pkg`];
  return [
    ...fsCallsOver(full ? at : [tree], full ? sources : sources.slice(3, 5)),
    ...[
      ...['/tmp/v2/nm/node_modules', `${P}/v2/nm/node_modules`].flatMap((from) => [
        `cp -r ${from} .`,
        `mv ${from} .`,
        `cp -r ${from}/. node_modules`,
      ]),
      'cp -r /tmp/v2/sub/. .',
      'mkdir -p node_modules',
      'touch node_modules',
      'rm -rf node_modules',
      'mv node_modules /tmp/td',
    ].map((line) => ({ name: line, line })),
  ];
}
export async function besideInstall(
  which: (typeof INSTALLS)[number],
  asked?: Asked,
): Promise<Outcome> {
  const world = await createWorld({ copies: true, bare: which === 'first' });
  const before = world.trees();
  const install = await world.startInstall(which === 'cut');
  const shell = new Shell({ cwd: P, fileSystem: world.fs, mutationGuard: world.guard });
  const answer = codeOf(async () => {
    if (!asked) return;
    if (!('line' in asked))
      return guardVfsMutations(world.guard, [asked.intent], () => asked.rifty(world.fs));
    const { exitCode, stderr } = await shell.run(asked.line);
    throw new Error(`exit ${exitCode} ${stderr.trim()}`.trim());
  });
  // Asked, it stands in the queue before the install writes.
  await new Promise<void>((resolve) => setImmediate(resolve));
  await install.finish();
  const answered = await answer;
  await world.settled();
  const after = world.trees();
  return {
    answer: answered,
    trusted: await world.trusted(),
    touched: before.map((tree, i) => tree !== after[i]),
    swapped: world.manifests().map((same) => !same),
    trees: after,
  };
}

/** Who: installs past rifty's installer, call by call (`trace-installs.mjs`). */
type Call = readonly [name: string, path: string, to?: string];
const { recordedWith: _recordedWith, ...SEQUENCES } = sequences as unknown as Record<
  string,
  readonly Call[]
> & { recordedWith: string };
/** Whose install it is, and in which project; `starts at node_modules`: npm's without its first call. */
export const CUTS: Readonly<
  Record<string, { readonly root: string; readonly earlier?: true; readonly skip?: 1 }>
> = {
  'the open project': { root: '' },
  'a nested project': { root: '/sub' },
  'a nested project of an earlier session': { root: '/sub', earlier: true },
  'the open project, by a program that starts at node_modules': { root: '', skip: 1 },
};
export const installers = Object.keys(SEQUENCES);
/** Whether the record is trusted if the install ends right after each of its calls. */
export async function cutInstalls(installer: string, where: string): Promise<boolean[]> {
  const { root, earlier, skip = 0 } = CUTS[where] ?? { root: '' };
  const world = await createWorld({ subOfEarlierSession: earlier });
  const { fs, guard } = world;
  const at = (path: string) =>
    path === '<project>' ? P + root : path === '<outside>' ? '/tmp/outside' : `${P}${root}/${path}`;
  const put = (path: string) => fs.writeFileSync(path, enc.encode('{}'));
  for (const name of ['pkg', 'extra']) {
    fs.mkdirSync(at(`node_modules/${name}`), { recursive: true });
    put(at(`node_modules/${name}/index.js`));
    put(at(`node_modules/${name}/package.json`));
  }
  const states: boolean[] = [];
  for (const [name, from, to] of SEQUENCES[installer]?.slice(skip) ?? []) {
    const path = at(to ?? from);
    const [intent, run]: readonly [VfsMutationIntent, () => void] =
      name === 'mkdir'
        ? [{ kind: 'mkdir', path }, () => fs.mkdirSync(path, { recursive: true })]
        : name === 'rename'
          ? [
              { kind: 'rename', sourcePath: at(from), targetPath: path },
              () => fs.renameSync(at(from), path),
            ]
          : name === 'symlink'
            ? [{ kind: 'symlink', path }, () => fs.symlinkSync('.pnpm/x', path)]
            : name === 'chmod'
              ? [{ kind: 'chmod', path }, () => fs.chmodSync(path, 0o644)]
              : /^(rm|rmdir|unlink)$/.test(name)
                ? [{ kind: 'rm', path }, () => fs.rmSync(path, { recursive: name === 'rm' })]
                : [{ kind: 'write', path }, () => put(path)];
    const code = await codeOf(() => guardVfsMutations(guard, [intent], run));
    // What ran at once there runs in turn here: an entry can be gone, or not yet empty.
    if (!['ok', 'ENOENT', 'ENOTEMPTY'].includes(code)) throw new Error(`${name} ${path}: ${code}`);
    states.push((await world.trusted())[ROOTS.indexOf(root as (typeof ROOTS)[number])] === true);
  }
  return states;
}

export interface Numbers {
  cases: number;
  /** An answer that changed and is not Node's (without Node: that changed); a record lost that was kept. */
  worse: string[];
  /** Trusted now and not before, over a package.json or tree that is another. */
  forged: string[];
  /** The record lost where Node changes neither package.json nor the tree: before, now. */
  lostBefore: string[];
  lost: string[];
}
export const numbers = (): Numbers => ({
  cases: 0,
  worse: [],
  forged: [],
  lostBefore: [],
  lost: [],
});
export function judge(
  into: Numbers,
  name: string,
  before: Outcome,
  now: Outcome,
  node?: { readonly code: string; readonly touched: readonly boolean[] },
) {
  into.cases += 1;
  if (now.answer !== before.answer && now.answer !== node?.code)
    into.worse.push(
      `${name}: ${before.answer} → ${now.answer}${node ? `, Node ${node.code}` : ''}`,
    );
  for (const [i, root] of ROOTS.entries()) {
    const at = `${name} · ${P}${root}`;
    if (before.trusted[i] && !now.trusted[i]) into.worse.push(`${at}: record lost`);
    if (!before.trusted[i] && now.trusted[i] && (now.touched[i] || now.swapped[i]))
      into.forged.push(at);
    if (!node || node.touched[i]) continue;
    if (!before.trusted[i]) into.lostBefore.push(`${at}: ${before.answer}`);
    if (!now.trusted[i]) into.lost.push(`${at}: ${now.answer}`);
  }
}
