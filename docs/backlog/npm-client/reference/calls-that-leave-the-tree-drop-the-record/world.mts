// A COI project with its tree installed by rifty's install command, so the package queue knows it, and what a program
// or a line of the terminal does in it. Beside it: a nested project, one whose tree holds only the record, a package
// installed inside `node_modules`, links to them, `/tmp` (another mount). Used by `finds.mts`.
const R = process.cwd();
const from = (path: string) => import(`${R}/packages/${path}`);
const { Shell } = await from('shell/src/index.ts');
const { guardVfsMutations } = await from('vfs/src/index.ts');
const { createMemoryFs } = await from('vfs/src/internal/index.ts');
const { planShadowSubstitutionsFromLockfile } = await from('npm-client/src/internal/index.ts');
const { installArtifactIdentity } = await from('workbench/src/glue/install-artifact-identity.ts');
const { createInstallStampAuthority } = await from('workbench/src/glue/install-stamp-authority.ts');
const { createPackageMutationExecutor } = await from(
  'workbench/src/glue/package-mutation-executor.ts',
);
const { createGuestLayout } = await from('workbench/src/workers/guest-layout.ts');
const { createOwnerVfsAuthorityComposition } = await from(
  'workbench/src/workers/owner-vfs-authority.ts',
);
const { createPackageAcquisitionAuthority } = await from(
  'workbench/src/workers/package-acquisition-authority.ts',
);
const { createProjectTerminalNamespace } = await from(
  'workbench/src/workers/project-terminal-namespace.ts',
);

export const P = '/home/project';
export const ROOTS = ['', '/sub', '/solo', '/node_modules/foo'];
export const RECORD = '.rifty-install-stamp.json';
export const MANIFEST = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const OWNER = '/ws/project';
const LOCK = { name: 'app', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {} };
const enc = new TextEncoder();
const project = (root: string) => ({
  projectId: root,
  root,
  slug: root,
  identity: installArtifactIdentity,
});

interface Execution {
  duringInstall(work: (placed: () => Promise<void>) => Promise<unknown>): Promise<unknown>;
}
export interface Maker {
  dir(path: string): void;
  file(path: string, text: string): void;
  link(target: string, path: string): void;
}
/** All but the records: the same under Node and rifty. */
export function seed(make: Maker) {
  const tree = (root: string, version: string) => {
    make.dir(`${root}/node_modules/pkg`);
    make.file(
      `${root}/package.json`,
      version === '1' ? MANIFEST : MANIFEST.replace('1.0.0', '2.0.0'),
    );
    make.file(`${root}/node_modules/pkg/index.js`, `code ${version}`);
  };
  for (const root of ROOTS) if (root !== '/solo') tree(P + root, '1');
  make.dir(`${P}/solo/node_modules`);
  make.file(`${P}/solo/package.json`, MANIFEST);
  for (const dir of ['/e', '/f', '/g']) make.dir(P + dir);
  make.file(`${P}/f/a.txt`, 'a');
  make.file(`${P}/h.txt`, 'h');
  make.dir('/tmp/nm/pkg');
  make.file('/tmp/nm/pkg/index.js', 'code 2');
  make.file('/tmp/tf', 't');
  for (const version of ['1', '2']) tree(`/tmp/v${version}/sub`, version);
  make.link('node_modules', `${P}/lnm`);
  make.link('sub', `${P}/lsub`);
  make.link('nowhere', `${P}/dang`);
}
export interface Reader {
  stat(path: string): { isDirectory: boolean; isSymbolicLink?: boolean };
  list(path: string): string[];
  read(path: string): string;
  readlink(path: string): string;
}
/** Each root's package.json and tree, without the records. */
export function trees(reader: Reader): string[] {
  const walk = (path: string): string => {
    if (path.endsWith(`/${RECORD}`)) return '';
    try {
      const stat = reader.stat(path);
      if (stat.isSymbolicLink) return `${path} -> ${reader.readlink(path)}\n`;
      if (!stat.isDirectory) return `${path} ${reader.read(path)}\n`;
      return `${path}/\n${reader
        .list(path)
        .sort()
        .map((name) => walk(`${path}/${name}`))
        .join('')}`;
    } catch {
      return `${path} -\n`;
    }
  };
  return ROOTS.map((root) => walk(`${P}${root}/package.json`) + walk(`${P}${root}/node_modules`));
}

/** `isBare`: no `node_modules`, nothing installed yet. */
export async function world({ isBare = false } = {}) {
  const { vfs, fsSync } = createMemoryFs();
  const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'probe',
    initialRoots: ['/'],
  });
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  owner.mkdirSync(OWNER, { recursive: true });
  let held: { started(): void; released: Promise<void> } | undefined;
  const packages = createPackageAcquisitionAuthority({
    stamps,
    adapter: {
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
      // The trees are seeded; only an install in hand writes one.
      install: (_request: unknown, execution: Execution) =>
        execution.duringInstall(async (placed: () => Promise<void>) => {
          if (held) {
            held.started();
            await held.released;
            owner.mkdirSync(`${OWNER}/node_modules/pkg`, { recursive: true });
            owner.writeFileSync(`${OWNER}/node_modules/pkg/index.js`, enc.encode('code 1'));
          }
          await placed();
          const provenance = { resolution: 'metadata', packages: [] };
          return {
            status: 'installed',
            packageJsonText: MANIFEST,
            shadowPlan: planShadowSubstitutionsFromLockfile(LOCK),
            result: { packages: [], lockfile: LOCK, conflicts: [], provenance },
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
    assertPortablePaths: (paths: string[]) => owner.assertPortablePaths(paths),
    activeProject: () => project(OWNER),
  });
  const { fileSystem: fs, mutationGuard: guard } = createProjectTerminalNamespace({
    layout: createGuestLayout(P, OWNER),
    fileSystem: owner,
    mutationGuard: (intents: unknown, run: unknown) => mutations.guardedMutationNow(intents, run),
  });
  seed({
    dir: (path) => fs.mkdirSync(path, { recursive: true }),
    file: (path, text) => fs.writeFileSync(path, enc.encode(text)),
    link: (target, path) => fs.symlinkSync(target, path),
  });
  if (isBare) fs.rmSync(`${P}/node_modules`, { recursive: true });
  const statusOf = async (root: string) =>
    (await stamps.check({ root: OWNER + root, slug: OWNER + root })).status;
  const install = (root = '') =>
    packages.dispatch({ type: 'terminal-install', project: project(OWNER + root), argv: [] });
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  for (const root of isBare ? ROOTS.slice(1, 3) : ROOTS) {
    await install(root);
    while ((await statusOf(root)) !== 'trusted') await turn();
  }
  const reader: Reader = {
    stat: (path) => fs.lstatSync(path),
    list: (path) => fs.readdirSync(path).map(({ name }: { name: string }) => name),
    read: (path) => Buffer.from(fs.readFileBytesSync(path)).toString(),
    readlink: (path) => fs.readlinkSync(path),
  };
  const shell = new Shell({ cwd: P, fileSystem: fs, mutationGuard: guard });
  return {
    fs,
    /** As runtime-js' `fs.*`: the intent, then the call in the guard's turn. */
    call: (intent: object, run: () => unknown) => guardVfsMutations(guard, [intent], run),
    line: (text: string) => shell.run(text),
    trees: () => trees(reader),
    trusted: async () => (await Promise.all(ROOTS.map(statusOf))).map((is) => is === 'trusted'),
    /** An install of the project that stands before its first write until `finish`. */
    async startInstall() {
      let started = () => {};
      let release = () => {};
      const begun = new Promise<void>((resolve) => {
        started = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      held = { started, released };
      const ended = install();
      await begun;
      return {
        async finish() {
          release();
          await ended;
        },
      };
    },
    async settled() {
      await guardVfsMutations(guard, [{ kind: 'write', path: `${P}/settled` }], () => {});
      for (let i = 0; i < 5; i++) await turn();
    },
  };
}
export const codeOf = async (run: () => unknown): Promise<string> => {
  try {
    await run();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};
