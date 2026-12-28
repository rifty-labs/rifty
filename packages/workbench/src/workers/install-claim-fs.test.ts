import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('install claim guarded filesystem', () => {
  it('loads real fixture bytes and preflights reserved ingress before writing a batch', () => {
    const { fs } = createInstallClaimFs(new MemoryFsSync());
    fs.loadFixture({ '/project/source.js': 'saved' });
    expect(decode(fs.readFileBytesSync('/project/source.js'))).toBe('saved');
    expect(() =>
      fs.loadFixture({ '/project/source.js': 'replaced', [installStampPath('/project')]: '{}' }),
    ).toThrow(/reserved/);
    expect(decode(fs.readFileBytesSync('/project/source.js'))).toBe('saved');
  });

  it('keeps claims privileged and read aliases cannot change their bytes', () => {
    const { fs, claims } = createInstallClaimFs(new MemoryFsSync());
    claims.write('/project', encode('claim'), { mkdirTree: true });
    fs.readFileBytesSync(installStampPath('/project')).fill(0);
    expect(decode(claims.read('/project')!)).toBe('claim');
    expect(() => fs.writeFileSync(installStampPath('/project'), encode('forged'))).toThrow(
      /reserved/,
    );
    // Its removal is its revocation (ADR-0261 correction 2026-12-28).
    fs.rmSync(installStampPath('/project'), {});
    expect(claims.read('/project')).toBeNull();
  });

  it('chmod changes the bits of a claim, never its bytes', () => {
    const { fs, claims } = createInstallClaimFs(new MemoryFsSync());
    claims.write('/project', encode('claim'), { mkdirTree: true });
    fs.chmodSync(installStampPath('/project'), 0o600);
    expect(fs.statSync(installStampPath('/project')).mode).toBe(0o600);
    expect(decode(claims.read('/project')!)).toBe('claim');
  });

  it('a claim leaves the time of node_modules as it was', () => {
    const memory = new MemoryFsSync();
    const { fs, claims } = createInstallClaimFs(memory);
    memory.mkdirSync('/project/node_modules', { recursive: true });
    memory.utimes('/project/node_modules', 1000, 2000);
    const timeAfter = (change: () => void) => {
      change();
      return memory.statSync('/project/node_modules').mtime;
    };
    const write = () => claims.write('/project', encode('claim'), { mkdirTree: true });
    expect([write, write, () => claims.remove('/project')].map(timeAfter)).toEqual(
      Array(3).fill(2000),
    );
    write();
    fs.renameSync('/project', '/moved');
    expect(claims.read('/moved')).toBeNull();
    expect(fs.statSync('/moved/node_modules').mtime).toBe(2000);
  });

  // As Node; the owner with COI revokes the claims of such a call before it too.
  it('removes and moves an installed project without its claim', () => {
    const { fs, claims } = createInstallClaimFs(new MemoryFsSync());
    const install = (root: string) => {
      claims.write(root, encode('claim'), { mkdirTree: true });
      fs.loadFixture({ [`${root}/node_modules/package/index.js`]: 'code' });
    };
    install('/moves');
    fs.renameSync('/moves', '/moved');
    expect(claims.read('/moved')).toBeNull();
    expect(decode(fs.readFileBytesSync('/moved/node_modules/package/index.js'))).toBe('code');

    install('/removes/inner');
    install('/removes');
    expect(() => fs.rmSync('/removes', {})).toThrow();
    expect(decode(claims.read('/removes')!)).toBe('claim');
    fs.rmSync('/removes', { recursive: true });
    expect(fs.existsSync('/removes')).toBe(false);
  });

  it('a claim file goes before the first other byte of its tree', () => {
    const memory = new MemoryFsSync();
    const { fs, claims } = createInstallClaimFs(memory);
    claims.write('/project', encode('claim'), { mkdirTree: true });
    const removed: string[] = [];
    const rmSync = memory.rmSync.bind(memory);
    memory.rmSync = (path, options) => {
      removed.push(path);
      rmSync(path, options);
    };
    fs.rmSync('/project', { recursive: true });
    expect(removed).toEqual([installStampPath('/project'), '/project']);
  });

  it('refuses a move that would make a claim of an ordinary file', () => {
    const { fs } = createInstallClaimFs(new MemoryFsSync());
    fs.loadFixture({ '/forged/.rifty-install-stamp.json': '{}' });
    fs.mkdirSync('/project', {});
    expect(() => fs.renameSync('/forged', '/project/node_modules')).toThrow(/reserved/);
  });

  it('ordinary recursive copy excludes claims while preserving dependency edits and extra files', () => {
    const { fs, claims } = createInstallClaimFs(new MemoryFsSync());
    claims.write('/project', encode('claim'), { mkdirTree: true });
    fs.loadFixture({
      '/project/node_modules/package/edited.js': 'edited',
      '/project/node_modules/package/extra.js': 'extra',
    });
    fs.cpSync('/project', '/copy', { recursive: true });
    expect(fs.existsSync(installStampPath('/copy'))).toBe(false);
    expect(decode(fs.readFileBytesSync('/copy/node_modules/package/edited.js'))).toBe('edited');
    expect(decode(fs.readFileBytesSync('/copy/node_modules/package/extra.js'))).toBe('extra');
  });
});
