import { SyncRpcDispatcher } from '@riftydev/kernel';
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import { createMemoryFs, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';
const PRIVATE = guestPrivateRoot(ROOT);
const bytes = new TextEncoder().encode('one');

function setup(publicRoot = '/home/project') {
  const { fsSync: owner } = createMemoryFs();
  owner.mkdirSync(ROOT, { recursive: true });
  const dispatcher = new SyncRpcDispatcher();
  installRuntimeJsFsHandlers(dispatcher, () => owner);
  const calls: string[] = [];
  const relay = new SyncRpcFsSync(
    (method, payload) => {
      calls.push(method);
      return dispatcher.dispatch({ method, payload });
    },
    (method, payload) => {
      calls.push(method);
      return dispatcher.dispatch({ method, payload, binary: true });
    },
  );
  const open = () => new ProjectTerminalFsSync(relay, createGuestLayout(publicRoot, ROOT));
  return { owner, open, calls };
}

describe('private terminal mount roots', () => {
  it('issues one owner call per small file operation after checking each mount once per view', () => {
    const { open, calls } = setup();
    const first = open();
    const second = open();
    for (const dir of ['/tmp', '/home/rifty']) {
      const file = `${dir}/a`;
      first.writeFileSync(file, bytes);
      expect(first.statSync(file).isFile).toBe(true);
      expect(first.readFileBytesSync(file)).toEqual(bytes);
      expect(first.existsSync(`${dir}/missing`)).toBe(false);
      expect(second.existsSync(file)).toBe(true);
      expect(second.readFileBytesSync(file)).toEqual(bytes);
      expect(calls.splice(0)).toEqual([
        'fs.lstat',
        'fs.mkdir',
        'fs.writeChunk',
        'fs.stat',
        'fs.readFileHead',
        'fs.exists',
        'fs.lstat',
        'fs.exists',
        'fs.readFileHead',
      ]);
    }
  });

  it.each(['file', 'link'])('rechecks a mount backed by a %s after repair', (kind) => {
    const { owner, open } = setup();
    const view = open();
    const tmp = `${PRIVATE}/tmp`;
    owner.mkdirSync(PRIVATE, { recursive: true });
    if (kind === 'file') owner.writeFileSync(tmp, bytes);
    else owner.symlinkSync('/home/project', tmp);
    expect(view.lstatSync('/tmp').isDirectory).toBe(false);
    owner.rmSync(tmp, {});
    expect(view.statSync('/tmp').isDirectory).toBe(true);
  });

  it('retries a failed mkdir on the same view', () => {
    const { owner, open } = setup();
    const view = open();
    owner.writeFileSync(PRIVATE, bytes);
    expect(() => view.existsSync('/tmp/a')).toThrow(/ENOTDIR/);
    owner.rmSync(PRIVATE, {});
    view.writeFileSync('/tmp/a', bytes);
    expect(owner.readFileBytesSync(`${PRIVATE}/tmp/a`)).toEqual(bytes);
  });

  it('still rejects a project entry appearing after a private cache hit', () => {
    const { owner, open } = setup('/');
    const view = open();
    view.writeFileSync('/tmp/a', bytes);
    expect(view.readFileBytesSync('/tmp/a')).toEqual(bytes);
    owner.mkdirSync(`${ROOT}/tmp`, {});
    expect(() => view.readFileBytesSync('/tmp/a')).toThrow(/EEXIST.*\/tmp/);
  });

  it.each(['/tmp', '/home/rifty'])('a sibling cannot remove or replace a warm %s mount', (dir) => {
    const { open } = setup();
    const first = linkView(open());
    const other = linkView(open());
    first.writeFileSync(`${dir}/a`, bytes);
    other.mkdirSync(`${dir}/sub`, {});
    other.symlinkSync(`${dir}/sub`, '/home/project/alias');
    expect(() => other.rmSync(dir, { recursive: true })).toThrow(/EPERM/);
    expect(() => other.rmSync('/home/project/alias/..', { recursive: true })).toThrow(/EPERM/);
    expect(() => other.renameSync(dir, `${dir}/moved`)).toThrow(/EPERM/);
    expect(() => other.renameSync(`${dir}/sub`, dir)).toThrow(/EPERM/);
    expect(first.readFileBytesSync(`${dir}/a`)).toEqual(bytes);
  });
});
