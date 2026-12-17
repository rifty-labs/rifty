import { VfsError } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';
const PRIVATE_TMP = `${guestPrivateRoot(ROOT)}/tmp`;
const PRIVATE_HOME = `${guestPrivateRoot(ROOT)}/home`;
const enc = new TextEncoder();

describe('ProjectTerminalFsSync private mount existence cache', () => {
  it('checks and creates each private mount root once across repeated accesses', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(ROOT, { recursive: true });
    const lstatSpy = vi.spyOn(fsSync, 'lstatSync');
    const mkdirSpy = vi.spyOn(fsSync, 'mkdirSync');
    const view = new ProjectTerminalFsSync(fsSync, createGuestLayout('/home/project', ROOT));

    view.writeFileSync('/tmp/a.txt', enc.encode('one'));
    view.statSyncOrNull('/tmp/a.txt');
    view.readFileBytesSync('/tmp/a.txt');
    view.existsSync('/tmp/missing.txt');
    view.writeFileSync('/home/rifty/rc', enc.encode('two'));
    view.statSyncOrNull('/home/rifty/rc');

    const tmpLstats = lstatSpy.mock.calls.filter(([p]) => p === PRIVATE_TMP);
    const homeLstats = lstatSpy.mock.calls.filter(([p]) => p === PRIVATE_HOME);
    const tmpMkdirs = mkdirSpy.mock.calls.filter(([p]) => p === PRIVATE_TMP);
    const homeMkdirs = mkdirSpy.mock.calls.filter(([p]) => p === PRIVATE_HOME);

    expect(tmpLstats).toHaveLength(1);
    expect(homeLstats).toHaveLength(1);
    expect(tmpMkdirs).toHaveLength(1);
    expect(homeMkdirs).toHaveLength(1);
  });

  it('does not cache a failed creation and keeps collision checks active on every call', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(ROOT, { recursive: true });
    let failOnce = true;
    const origMkdir = fsSync.mkdirSync.bind(fsSync);
    vi.spyOn(fsSync, 'mkdirSync').mockImplementation((path, options) => {
      if (path === PRIVATE_TMP && failOnce) {
        failOnce = false;
        throw new VfsError('EIO', path, 'transient failure');
      }
      return origMkdir(path, options);
    });

    const view = new ProjectTerminalFsSync(fsSync, createGuestLayout('/', ROOT));
    expect(() => view.existsSync('/tmp/a')).toThrow(/transient failure/);
    // Retry succeeds and creates the private mount.
    expect(view.existsSync('/tmp/a')).toBe(false);
    expect(fsSync.statSync(PRIVATE_TMP).isDirectory).toBe(true);

    // Later collision in the project tree is still caught on every access.
    fsSync.mkdirSync(`${ROOT}/tmp`, { recursive: true });
    expect(() => view.existsSync('/tmp/a')).toThrow(/EEXIST.*\/tmp/);
  });
});
