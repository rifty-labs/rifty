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
import { MemoryFsSync, dirname, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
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
  const guard: VfsMutationGuard = (intents, apply) => {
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
  const answer = (method: string, request: unknown, binary: boolean): unknown => {
    exchanges++;
    const { run, decode } = handlers.get(method) as Entry;
    const reply = run(binary && decode ? decode(request as Uint8Array) : request);
    // ADR-0667: with nothing ahead the owner answers in the call's turn.
    if (reply instanceof Promise) throw new Error(`${method} answered later`);
    return reply;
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
