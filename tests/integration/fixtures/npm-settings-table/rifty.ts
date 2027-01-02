/** rifty's npm over a row by each way an install starts: typed, a program's, an opened project's. */
import { vi } from 'vitest';
import { registerBuiltins } from '../../../../packages/io/src/index.ts';
import { baseBuiltins } from '../../../../packages/runtime-js/src/builtins/groups/base.ts';
import { RIFTY_LOGIN_ENV } from '../../../../packages/runtime-js/src/index.ts';
import type { FsSync } from '../../../../packages/vfs/src/index.ts';
import {
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
} from '../../../../packages/vfs/src/internal/index.ts';
import type { OwnerToPageFrame } from '../../../../packages/workbench/src/glue/pty-protocol.ts';
import { createProxiedRegistryClient } from '../../../../packages/workbench/src/glue/registry-fetch.ts';
import { SyncMirrorVfs } from '../../../../packages/workbench/src/glue/sync-mirror-vfs.ts';
import { packageRestoreFailure } from '../../../../packages/workbench/src/workbench/project-materialization.ts';
import { createGuestLayout } from '../../../../packages/workbench/src/workers/guest-layout.ts';
import { installToolchainPackages } from '../../../../packages/workbench/src/workers/no-coi-toolchain-install.ts';
import { createNpmInstalls } from '../../../../packages/workbench/src/workers/npm-install-route.ts';
import { runNpmHere } from '../../../../packages/workbench/src/workers/npm-process-run.ts';
import { createOwnerPackageState } from '../../../../packages/workbench/src/workers/owner-package-state.ts';
import { createOwnerVfsAuthorityComposition } from '../../../../packages/workbench/src/workers/owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from '../../../../packages/workbench/src/workers/project-terminal-namespace.ts';
import { createWorkbenchProjectRuntime } from '../../../../packages/workbench/src/workers/workbench-project-runtime.ts';
import { type Reading, answer, leftOf, manifestOf, reading } from './registry.ts';
import { type Row, SECRETS, TERMINAL } from './rows.ts';

const PUBLIC = '/home/project';
const ROOT = '/projects/app/tree';
const PROXY = 'https://proxy.test/npm';
const RESOLVER = 'https://eddy.test/resolve';
const NPMJS = 'https://registry.npmjs.org';
const GUEST = { project: PUBLIC, home: '/home/rifty', usr: '/usr/local' } as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const guest = (text: string) =>
  text.replace(/<(project|home|usr)>/g, (_, name: keyof typeof GUEST) => GUEST[name]);
const named = (text: string) =>
  Object.entries(GUEST).reduce((said, [name, path]) => said.replaceAll(path, `<${name}>`), text);
const quoted = (word: string) => `'${guest(word)}'`;

/** The network of a page; `refusal`: its answer to an address, when it is not the package. */
export function createNetwork(refusal?: (address: string) => Response | undefined) {
  const asked: string[] = [];
  /** Of Eddy, which is down. */
  const resolved: string[] = [];
  const respond = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    // Of one path the same address.
    const address = String(input).replace(PROXY, NPMJS).replace('%2F', '%2f');
    if (address.startsWith(RESOLVER)) {
      resolved.push(address);
      return new Response('', { status: 503 });
    }
    const key = new Headers(init?.headers).get('authorization') ?? '-';
    asked.push(`${address} ${key}`);
    const refused = refusal?.(address);
    if (refused !== undefined) return refused;
    const body = answer(address);
    return new Response(body as BodyInit | null, { status: body === null ? 404 : 200 });
  };
  return { asked, resolved, fetch: respond };
}

function write(fs: FsSync, path: string, text: string) {
  fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(path, encoder.encode(text));
}
function fill(fs: FsSync, row: Row) {
  const { files, cwd = '', lock, isOld } = row;
  write(fs, `${PUBLIC}/package.json`, manifestOf(row));
  if (lock !== undefined) write(fs, `${PUBLIC}/package-lock.json`, lock);
  for (const [path, text] of Object.entries(files)) write(fs, guest(path), guest(text));
  fs.mkdirSync(`${PUBLIC}/${cwd}`, { recursive: true });
  if (isOld) makeOld(fs, `${PUBLIC}/node_modules`, Date.now() - 3_600_000);
}
function makeOld(fs: FsSync, path: string, at: number) {
  if (fs.statSync(path).isDirectory)
    for (const { name } of fs.readdirSync(path)) makeOld(fs, `${path}/${name}`, at);
  fs.utimes(path, at, at);
}
/** All files, except those of `row`; npm's own lock in node_modules keeps a login of the given one. */
function writtenOver(fs: FsSync, row: Row, roots: Readonly<Record<string, string>>): string {
  const given = new Set(
    [...Object.keys(row.files).map(guest), `${PUBLIC}/package-lock.json`].map((path) =>
      Object.entries(roots).reduce((at, [from, to]) => at.replace(from, to), path),
    ),
  );
  const walk = (path: string): string[] =>
    fs.readdirSync(path === '' ? '/' : path).flatMap(({ name, isDirectory, isSymbolicLink }) => {
      const at = `${path}/${name}`;
      if (isSymbolicLink) return [];
      if (isDirectory) return walk(at);
      const own = row.lock?.includes('@') && at.endsWith('/node_modules/.package-lock.json');
      return given.has(at) || own ? [] : [`${at}\n${decoder.decode(fs.readFileBytesSync(at))}`];
    });
  return walk('').join('\n');
}
const lockIn = (fs: FsSync, root: string) => {
  const path = `${root}/package-lock.json`;
  return fs.existsSync(path) ? decoder.decode(fs.readFileBytesSync(path)) : null;
};
const leftIn = (fs: FsSync, root: string, { with: more }: Row) => {
  if (more === undefined) return undefined;
  const tree = `${root}/node_modules`;
  const names = fs.existsSync(tree) ? fs.readdirSync(tree).map(({ name }) => name) : [];
  return leftOf(names, fs.existsSync(`${root}/ran`));
};

export type Way = 'typed' | 'program' | 'opening' | 'toolchain.install';

/** `asked`: what the network of `createNetwork` got. */
export async function riftyReading(way: Way, row: Row, asked: string[]): Promise<Reading> {
  const { output, lock, error, written, left } = await run(way, row, asked);
  for (const one of SECRETS) {
    if (output.includes(one)) throw new Error(`${way} printed ${one}: ${output}`);
    if (written.includes(one)) throw new Error(`${way} wrote ${one}: ${written}`);
  }
  return reading(asked, output, error === undefined ? lock : null, error, left);
}

interface Run {
  readonly output: string;
  readonly lock: string | null;
  readonly written: string;
  readonly error?: string;
  readonly left?: readonly string[];
}
async function run(way: Way, row: Row, asked: string[]): Promise<Run> {
  // As every worker entry does.
  registerBuiltins([baseBuiltins]);
  asked.length = 0;
  let output = '';
  const say = (text: string) => {
    output += text;
  };
  let error: string | undefined;
  const failing = async (work: () => Promise<number>) => {
    const before = output.length;
    const code = await work().catch((thrown) => {
      output += `${String(thrown)}\n`;
      return 1;
    });
    if (code !== 0) error = named(output.slice(before));
  };
  if (way === 'toolchain.install') {
    const { vfs, fsSync } = createMemoryFs();
    setSyncMirror(fsSync, { async: vfs });
    fill(fsSync, row);
    const { warn } = console;
    console.warn = (text: string) => say(`${text}\n`);
    try {
      await failing(async () => {
        await installToolchainPackages({ cwd: PUBLIC, registryUrl: PROXY }, new SyncMirrorVfs());
        return 0;
      });
    } finally {
      console.warn = warn;
      resetSyncMirror();
    }
    const written = writtenOver(fsSync, row, {});
    const left = leftIn(fsSync, PUBLIC, row);
    return { output: named(output), lock: lockIn(fsSync, PUBLIC), written, error, left };
  }

  const memory = createMemoryFs();
  const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(memory.fsSync, {
    ownerEpoch: 'npm-settings-table',
    initialRoots: ['/'],
  });
  const ownerMirror = () => setSyncMirror(authority, { async: memory.vfs });
  ownerMirror();
  const guestFs = new ProjectTerminalFsSync(authority, createGuestLayout(PUBLIC, ROOT, true));
  authority.mkdirSync(ROOT, { recursive: true });
  fill(guestFs, row);
  const config = {
    cfg: {
      ...{ runtime: 'node-cli' as const, root: ROOT, entryPath: `${ROOT}/index.js` },
      ...{ packageName: 'app', packageVersion: '1.0.0', installDeps: {}, seedFiles: {} },
      packageJson: manifestOf(row),
    },
    ...{ templateId: 'app', slug: 'app', fromScratch: !!row.fromScratch },
  };
  const packageState = createOwnerPackageState({
    initial: config,
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    installStampClaims,
    publicRoot: PUBLIC,
    flush: () => authority.flush(),
    nodeWorkerRuntimeEnv: {
      RIFTY_NPM_IMAGE: 'https://host.test/npm.img',
      RIFTY_NPM_IMAGE_MODE: 'fallback',
    },
    log: say,
    registry: createProxiedRegistryClient({ proxyPrefix: PROXY }),
    resolverUrl: () => RESOLVER,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  const args = row.args.map(guest);
  const env = Object.fromEntries(
    Object.entries(row.env).map(([name, value]) => [name, guest(value)]),
  );
  const cwd = row.cwd ? `${PUBLIC}/${row.cwd}` : PUBLIC;
  if (way === 'opening') {
    await failing(async () => {
      const failure = packageRestoreFailure(await packageState.activateAndEnsure(config));
      output += failure ?? '';
      return failure === undefined ? 0 : 1;
    });
  } else {
    let exit = 0;
    const runtime = createWorkbenchProjectRuntime({
      ...{ projectRoot: ROOT, publicRoot: PUBLIC, packageConfig: config, authority, packageState },
      npm: { fs: authority, prepare: async () => {}, mode: 'fallback' },
      nodeEntryWorkerUrl: 'https://host.test/node-entry.js',
      devServerWorkerUrl: 'https://host.test/dev-server.js',
      nodeWorkerRuntimeEnv: {},
      mutationGuard: async (_intents, apply) => await apply(),
      publicationBarrier: async () => {},
      send(frame: OwnerToPageFrame) {
        if (frame.type === 'pty:chunk') output += decoder.decode(frame.data);
        if (frame.type === 'pty:exit') exit = frame.code;
      },
    });
    await failing(async () => {
      if (way === 'typed') {
        const session = { sid: 'typed' };
        // A terminal has its own of these.
        const given = Object.entries(env).filter(([name]) => !(name in TERMINAL));
        const own = Object.fromEntries(given);
        runtime.handlePtyFrame({ type: 'pty:open', ...session, env: own });
        const line = `cd ${cwd} && npm ${args.map(quoted).join(' ')}`;
        const size = { cols: 80, rows: 24, isTTY: true };
        await runtime.handlePtyFrame({ type: 'pty:exec', ...session, rid: 'npm', line, ...size });
        return exit;
      }
      const installs = createNpmInstalls(runtime.installForProgram);
      const shown = { write: say };
      const proc = {
        ...{ pid: 2, cwd: () => cwd, env: { ...RIFTY_LOGIN_ENV, ...env } },
        ...{ stdout: shown, stderr: shown, on() {}, removeListener() {}, kill() {} },
      } as unknown as NodeJS.Process;
      // Each has its own view of the files, in its own Worker.
      setSyncMirror(guestFs, { async: memory.vfs });
      // It asks the owner each 50 ms.
      const { setTimeout: later } = globalThis;
      vi.stubGlobal('setTimeout', (work: () => void) => later(work, 0));
      try {
        return await runNpmHere(args, proc, (message) => {
          ownerMirror();
          return installs.handle(message);
        });
      } finally {
        vi.stubGlobal('setTimeout', later);
      }
    });
    ownerMirror();
    await runtime.close();
  }
  await packageState.quiesce();
  const lock = lockIn(authority, ROOT);
  const left = leftIn(authority, ROOT, row);
  const written = writtenOver(authority, row, {
    [GUEST.project]: ROOT,
    [GUEST.home]: '/projects/app/guest/home',
    [GUEST.usr]: '/projects/app/guest/usr/local',
  });
  resetSyncMirror();
  return { output: named(output), lock, written, error, left };
}
