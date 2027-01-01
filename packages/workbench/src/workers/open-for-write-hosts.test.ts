/**
 * An open for writing in one exchange (ADR-0645) against the separate ones, on the Workbench's whole
 * stack: guest `node:fs` → `ProjectTerminalFsSync` → sync-RPC client → the owner's handlers under the
 * child guard → npm image overlay → owner authority, package FIFO, project VFS. Names Node has no
 * answer for: mounts, a directory only the namespace shows, outside every mount, the npm image, a
 * read-only twin and system directory, the reserved `.rifty`, an install claim, links across mounts.
 * The program's answer, the files, what the guard is asked, the revisions and what is published are
 * the same, in the same order; only the exchanges differ.
 */
import { loadBuiltin } from '@riftydev/io';
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { VfsMutationGuard } from '@riftydev/vfs';
import {
  MemoryFsSync,
  VfsError,
  dirname,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { npmMount } from './npm-image.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import { decoder, encoder, nextTask, stack } from './test-fixtures/owner-inline-stack.ts';

afterEach(() => resetSyncMirror());

type Fs = typeof import('node:fs');
const NPM = '/usr/local/lib/node_modules/npm';

/** One guest process of an open project, and all its opens leave at the owner in `events`. */
async function guest(oneExchange: boolean) {
  const h = await stack();
  const base = guestPrivateRoot(h.root);
  const image = new MemoryFsSync();
  image.mkdirSync(`${base}${NPM}`, { recursive: true });
  image.mkdirSync(`${base}/usr/local/bin`, { recursive: true });
  image.writeFileSync(`${base}${NPM}/package.json`, encoder.encode('OLD'));
  image.symlinkSync('../lib/node_modules/npm/package.json', `${base}/usr/local/bin/npm`);
  const mounted = createNoCoiProjectFs(h.authority);
  mounted.mount(npmMount(h.authority, image, base, true));
  const twin = `${dirname(h.root)}/.twin+pkg/node_modules/pkg`;
  h.authority.mkdirSync(twin, { recursive: true });
  h.authority.writeFileSync(`${twin}/x`, encoder.encode('OLD'));
  h.authority.mkdirSync(`${base}/bin`, { recursive: true });
  h.authority.writeFileSync(`${base}/bin/bash`, encoder.encode('OLD'));

  const events: string[] = [];
  const owned = (text: string) => text.replaceAll(dirname(h.root), '<owner>');
  /** Thrown by the guard at its next question. */
  const refusal: { next?: Error } = {};
  const guard: VfsMutationGuard = (intents, apply) => {
    const { next } = refusal;
    refusal.next = undefined;
    if (next) throw next;
    events.push(`guard ${owned(JSON.stringify(intents))}`);
    return h.guard(intents, apply);
  };
  type Entry = { run: (request: unknown) => unknown; decode?: (body: Uint8Array) => unknown };
  const handlers = new Map<string, Entry>();
  installRuntimeJsFsHandlers(
    {
      register: (
        method: string,
        run: Entry['run'],
        options?: { decodeBinaryRequest?: Entry['decode'] },
      ) => handlers.set(method, { run, decode: options?.decodeBinaryRequest }),
    } as never,
    () => mounted.fs,
    guard,
  );
  let exchanges = 0;
  /** Another program, after each exchange of this one; its own exchanges are not counted. */
  const other: { after?: ((exchange: number) => void) | undefined } = {};
  const answer = (method: string, request: unknown, binary: boolean): unknown => {
    const exchange = ++exchanges;
    const { run, decode } = handlers.get(method) as Entry;
    try {
      const reply = run(binary && decode ? decode(request as Uint8Array) : request);
      // ADR-0667: with nothing ahead the owner answers in the call's turn.
      if (reply instanceof Promise) throw new Error(`${method} answered later`);
      return reply;
    } finally {
      const { after } = other;
      other.after = undefined;
      after?.(exchange);
      other.after = after;
      exchanges = exchange;
    }
  };
  const client = new SyncRpcFsSync(
    (method, request) => answer(method, request, false),
    (method, body) => answer(method, body, true),
  );
  const view = new ProjectTerminalFsSync(client, createGuestLayout('/home/project', h.root, true));
  view.mountTwin('/.rifty/twins/pkg', twin);
  // The view of before: no such call, every open is the separate ones.
  if (!oneExchange) Object.defineProperty(view, 'openForWriteSync', { value: undefined });
  setSyncMirror(view);
  const fs = loadBuiltin('fs') as unknown as Fs;
  // The first look at a directory only the namespace shows makes its private entry at the owner; not an open's.
  for (const shown of ['/home', '/usr']) fs.statSync(shown);
  fs.writeFileSync('/home/project/f', 'OLD');
  fs.mkdirSync('/home/project/node_modules/pkg', { recursive: true });
  fs.mkdirSync('/tmp/d');
  fs.writeFileSync('/tmp/f', 'OLD');
  fs.symlinkSync('/tmp', '/home/project/to-tmp');
  fs.symlinkSync('/home/project/f', '/tmp/to-project');
  fs.symlinkSync(NPM, '/home/project/to-npm');
  fs.symlinkSync('/.rifty/twins/pkg/x', '/home/project/to-twin');
  h.authority.mkdirSync(`${h.root}/.rifty`, { recursive: true });
  return {
    h,
    fs,
    view,
    refusal,
    other,
    client,
    events,
    take: () => {
      const taken = exchanges;
      exchanges = 0;
      return taken;
    },
    mark: () => ({ revision: h.authority.treeRevision, frames: h.frames.length }),
    /** Revisions made and frames published since `mark`, without what differs by run. */
    since: (from: { revision: number; frames: number }) => [
      `revisions ${h.authority.treeRevision - from.revision}`,
      ...h.frames.slice(from.frames).map((frame) => {
        const state = (frame as { frame?: { entries?: readonly { path: string }[] } }).frame;
        return owned(`${frame.type} ${(state?.entries ?? []).map((e) => e.path).join()}`);
      }),
    ],
  };
}

const PATHS = [
  '/home/project/new',
  '/home/project/f',
  '/home/project/package.json',
  '/home/project/src',
  '/home/project/none/x',
  '/home/project/f/x',
  '/home/project/node_modules/pkg/index.js',
  '/home/project/node_modules/pkg/package.json',
  '/home/project/node_modules/pkg/none/x',
  '/home/project',
  '/tmp/new',
  '/tmp/f',
  '/tmp/d',
  '/tmp',
  '/home/rifty/new',
  '/home/rifty',
  '/usr/local/new',
  '/usr/local/bin/new',
  '/usr/local/bin/npm',
  '/usr/local/bin',
  '/usr/local/lib/node_modules/pkg',
  `${NPM}/package.json`,
  `${NPM}/new`,
  `${NPM}/none/x`,
  NPM,
  '/',
  '/home',
  '/usr',
  '/new',
  '/home/new',
  '/nowhere/x',
  '/.rifty/twins/pkg/x',
  '/.rifty/twins/pkg/new',
  '/.rifty/twins/pkg',
  '/.rifty/new',
  '/bin/bash',
  '/bin/new',
  '/bin',
  '/usr/bin/new',
  '/home/project/.rifty/x',
  '/home/project/.rifty',
  installStampPath('/home/project'),
  `${installStampPath('/home/project')}/x`,
  '/home/project/to-tmp',
  '/home/project/to-tmp/new',
  '/home/project/to-tmp/f',
  '/tmp/to-project',
  '/home/project/to-npm/new',
  '/home/project/to-npm/package.json',
  '/home/project/to-twin',
];

const flagsOf = ({ constants: C }: Fs): (string | number)[] => [
  ...['wx', 'w', 'r+', 'a', 'ax', 'w+', 'a+', 'wx+'],
  C.O_WRONLY,
  C.O_WRONLY | C.O_TRUNC,
  C.O_WRONLY | C.O_CREAT | C.O_NOFOLLOW,
  C.O_RDWR | C.O_CREAT | C.O_EXCL | C.O_TRUNC | C.O_NOFOLLOW,
  C.O_WRONLY | C.O_DIRECTORY,
];

/** Every flag on `path` in one project: the program's answer, the file, then the owner's events. */
async function table(path: string, oneExchange: boolean) {
  const g = await guest(oneExchange);
  const { fs } = g;
  const attempt = (run: () => unknown): string => {
    try {
      return `ok ${String(run())}`;
    } catch (error) {
      const { name, code, errno, syscall, message } = error as NodeJS.ErrnoException;
      return [name, code, errno, syscall, message].join('|');
    }
  };
  const content = () => attempt(() => fs.readFileSync(path, 'utf8'));
  const before = content();
  const rows: string[] = [];
  let exchanges = 0;
  for (const [form, flags] of flagsOf(fs).flatMap((f) => [
    ['openSync', f] as const,
    ...(typeof f === 'string' ? [['createWriteStream', f] as const] : []),
  ])) {
    await nextTask();
    const from = g.mark();
    g.events.length = 0;
    g.take();
    let answer: string;
    if (form === 'openSync') {
      let fd = -1;
      answer = attempt(() => {
        fd = fs.openSync(path, flags, 0o640);
        return '';
      });
      exchanges += g.take();
      const opened = g.since(from);
      if (fd !== -1) {
        answer += ` mode ${(fs.fstatSync(fd).mode & 0o777).toString(8)} ${attempt(() => fs.writeSync(fd, 'Z'))}`;
        fs.closeSync(fd);
      }
      answer += ` {${opened.join('; ')}}`;
    } else {
      const s = fs.createWriteStream(path, { flags: flags as string });
      answer = await new Promise<string>((done) => {
        const said: string[] = [];
        s.on('open', () => said.push(`open {${g.since(from).join('; ')}}`));
        s.on('error', (e: Error) =>
          said.push(
            attempt(() => {
              throw e;
            }),
          ),
        );
        s.on('close', () => done(said.join(' ')));
        s.end('Z');
      });
      exchanges += g.take();
    }
    const events = g.events.join(' ');
    rows.push(
      [form, flags, path, answer, content(), g.since(from).join('; '), events].join('\n  '),
    );
    // As it was, for the next flag.
    await nextTask();
    if (content() !== before)
      attempt(() =>
        before === 'ok OLD'
          ? fs.writeFileSync(path, 'OLD')
          : before.startsWith('ok')
            ? fs.writeFileSync(path, before.slice(3))
            : fs.unlinkSync(path),
      );
  }
  expect(g.h.fatal).toEqual([]);
  return { rows, exchanges };
}

describe('an open for writing in one exchange is the separate ones', () => {
  it.each(PATHS)('%s', async (path) => {
    const separate = await table(path, false);
    const one = await table(path, true);
    expect(one.rows).toEqual(separate.rows);
  });
});

it('a plain name of each writable mount opens in one exchange, the owner asked nothing else', async () => {
  const g = await guest(true);
  // A process's first call into a mount makes its directory at the owner.
  for (const mount of ['/tmp', '/home/rifty', '/usr/local']) g.fs.existsSync(mount);
  for (const path of ['/home/project/n', '/tmp/n', '/home/rifty/n', '/usr/local/n'])
    for (const flags of ['wx', 'w', 'a', 'r+']) {
      await nextTask();
      g.take();
      const fd = g.fs.openSync(path, flags);
      expect([path, flags, g.take()]).toEqual([path, flags, 1]);
      g.fs.closeSync(fd);
    }
  expect(decoder.decode(g.h.authority.readFileBytesSync(`${g.h.root}/n`))).toBe('');
  // The open file is named in the guest's namespace, not by its owner path.
  const write = { create: true, exclusive: false, truncate: false, mode: 0o644 };
  expect(g.view.openForWriteSync('/tmp/n', write)?.pathSync()).toBe('/tmp/n');
});

// The installed runtime's: Node's own class, which opens through `fs.open` (`process-streams.ts`). The rows of
// `fs-open-owner-calls.test.ts` count the class of `fs-streams.ts`.
it('the `createWriteStream` of a running program opens in one exchange', async () => {
  const g = await guest(true);
  const { Writable } = loadBuiltin('stream') as unknown as typeof import('node:stream');
  for (const [path, flags] of [
    ['/home/project/n', 'wx'],
    ['/home/project/n', 'w'],
    ['/home/project/f', 'a'],
    ['/home/project/f', 'r+'],
  ] as const) {
    await nextTask();
    g.take();
    const s = g.fs.createWriteStream(path, { flags });
    expect(s).toBeInstanceOf(Writable);
    await new Promise((done, fail) => s.on('open', done).on('error', fail));
    expect([path, flags, g.take()]).toEqual([path, flags, 1]);
    await new Promise<void>((done) => s.on('close', done).end());
  }
});

it('the mount of a first open cannot be made: that error, not a second try', async () => {
  for (const oneExchange of [false, true]) {
    const g = await guest(oneExchange);
    const view = new ProjectTerminalFsSync(
      g.client,
      createGuestLayout('/home/project', g.h.root, true),
    );
    if (!oneExchange) Object.defineProperty(view, 'openForWriteSync', { value: undefined });
    setSyncMirror(view);
    g.h.authority.rmSync(`${guestPrivateRoot(g.h.root)}/tmp`, { recursive: true });
    g.refusal.next = new VfsError('EIO', '/tmp');
    expect(() => g.fs.openSync('/tmp/n', 'w')).toThrow(expect.objectContaining({ code: 'EIO' }));
  }
});

type Store = Awaited<ReturnType<typeof guest>>['h']['authority'];
interface Race {
  before(store: Store, at: string): void;
  /** What another program does, its writes admitted already: at the owner's store. */
  readonly steps: readonly [(store: Store, at: string) => void, (store: Store, at: string) => void];
  /** This program's open and what it finds. */
  open(fs: Fs): string;
  /** What no order of the three leads to in Node. */
  readonly wrong: string;
}
const RACED = '/home/project/race';
const code = (run: () => string): string => {
  try {
    return run();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code as string;
  }
};
const taking = (fs: Fs) =>
  code(() => {
    fs.closeSync(fs.openSync(`${RACED}/lock`, 'wx'));
    return 'made';
  });
/** `wx` of the other program: false when the lock is there. */
const take = (store: Store, at: string) => {
  if (store.existsSync(`${at}/lock`)) throw new VfsError('EEXIST', `${at}/lock`);
  store.writeFileSync(`${at}/lock`, encoder.encode('THEIRS'));
};
const becomeDirectory = (store: Store, at: string) => {
  store.rmSync(at, {});
  store.mkdirSync(at, {});
};
const RACES: Record<string, Race> = {
  'a lock file is let go, then taken': {
    before: (store, at) => {
      store.mkdirSync(at, {});
      store.writeFileSync(`${at}/lock`, encoder.encode('HELD'));
    },
    steps: [(store, at) => store.rmSync(`${at}/lock`, {}), take],
    open: taking,
    wrong: 'made',
  },
  'a file becomes the directory of the lock file, that is taken': {
    before: (store, at) => store.writeFileSync(at, encoder.encode('')),
    steps: [becomeDirectory, take],
    open: taking,
    wrong: 'made',
  },
  'a directory goes, then a file is renamed over the one made': {
    before: (store, at) => {
      store.mkdirSync(at, {});
      store.writeFileSync(`${at}.next`, encoder.encode('OTHER'));
    },
    steps: [
      (store, at) => store.rmSync(at, { recursive: true }),
      (store, at) => {
        if (!store.existsSync(at)) throw new VfsError('ENOENT', at);
        store.renameSync(`${at}.next`, at);
      },
    ],
    open: (fs) =>
      code(() => {
        fs.writeSync(fs.openSync(RACED, 'w'), 'Z');
        return fs.readFileSync(RACED, 'utf8');
      }),
    wrong: 'ZTHER',
  },
  'a file comes, then turns into a directory': {
    before: () => {},
    steps: [(store, at) => store.writeFileSync(at, encoder.encode('')), becomeDirectory],
    open: (fs) =>
      code(() => (fs.fstatSync(fs.openSync(RACED, 'r+')).isFile() ? 'file' : 'directory opened')),
    wrong: 'directory opened',
  },
};

it.each(Object.keys(RACES))('while a program opens, at any two moments %s', async (name) => {
  const { before, steps, open, wrong } = RACES[name] as Race;
  const found: string[] = [];
  let acted = 0;
  for (let first = 1; first <= 5; first++)
    for (let second = first; second <= 6; second++) {
      const g = await guest(true);
      const at = `${g.h.root}/race`;
      before(g.h.authority, at);
      await nextTask();
      g.take();
      const due = [first, second];
      g.other.after = (exchange) => {
        while (due[0] === exchange) {
          due.shift();
          // Not possible at that moment: it did nothing.
          if (
            code(() => String(steps[due.length === 1 ? 0 : 1](g.h.authority, at))) === 'undefined'
          )
            acted++;
          else due.push(Number.NaN);
        }
      };
      const answer = open(g.fs);
      g.other.after = undefined;
      if (answer === wrong && due.length === 0) found.push(`${first} ${second}`);
    }
  expect(acted).toBeGreaterThan(0);
  expect(found).toEqual([]);
});
