import { Shell } from '@riftydev/shell';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createGuestLayout } from './guest-layout.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { emptyNpmImage, npmMount } from './npm-image.ts';
import { withBash } from './owner-npm-image.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import { bashMount } from './readonly-mount.ts';

const root = '/projects/one/tree';
it.each(['guest', 'standalone', 'beside npm'])(
  'bash is a readable executable (%s)',
  async (tier) => {
    const store = new MemoryFsSync();
    store.mkdirSync(root, { recursive: true });
    const controller = createNoCoiProjectFs(store);
    if (tier === 'standalone') controller.mount(bashMount(store));
    if (tier === 'beside npm') controller.mount(npmMount(store, emptyNpmImage(), '', false));
    const fileSystem = linkView(
      tier === 'guest'
        ? new ProjectTerminalFsSync(withBash(store, root), createGuestLayout('/proj', root))
        : controller.fs,
    );
    const cwd = tier === 'guest' ? '/proj' : root;
    const shell = new Shell({ fileSystem, cwd, env: { PATH: '/usr/bin:/bin' } });
    for (const path of ['/bin/bash', '/usr/bin/bash']) {
      expect(fileSystem.statSync(path).mode! & 0o111).toBe(0o111);
      expect(new TextDecoder().decode(fileSystem.readFileBytesSync(path))).toBe(
        '#!/usr/lib/rifty/bash\n',
      );
      expect(() => fileSystem.writeFileSync(path, new Uint8Array())).toThrow(
        expect.objectContaining({ code: 'EROFS' }),
      );
      expect(() => fileSystem.chmodSync(path, 0)).toThrow(
        expect.objectContaining({ code: 'EROFS' }),
      );
      const result = await shell.run(`${path} -c 'echo "$BASH:$0" {1..2}'`);
      expect(result.stdout, result.stderr).toBe(`${path}:${path} 1 2\n`);
    }
    expect(store.existsSync('/bin/bash')).toBe(false);
    const result = await shell.run("env bash -c 'echo $0:$BASH'");
    expect(result.stdout, result.stderr).toBe('bash:/usr/bin/bash\n');
  },
);

it('a project program on PATH wins over the image', async () => {
  const store = new MemoryFsSync();
  store.loadFixture({ '/proj/bash': '#!/bin/sh\necho mine\n' });
  const controller = createNoCoiProjectFs(store);
  controller.mount(bashMount(store));
  const sh = new Shell({
    fileSystem: controller.fs,
    cwd: '/proj',
    env: { PATH: '/proj:/bin' },
    execBin: async () => 0,
  });
  expect((await sh.run('bash -c true')).stdout).toBe('mine\n');
});

it('a project whose own files hold /bin keeps it whole', () => {
  const store = new MemoryFsSync();
  store.loadFixture({ '/bin/cli.js': '', '/package.json': '{}' });
  const controller = createNoCoiProjectFs(store);
  for (const image of [
    bashMount(store, '', '/'),
    npmMount(store, emptyNpmImage(), '', false, '/'),
  ]) {
    controller.mount(image);
    expect(controller.fs.readdirSync('/bin').map((entry) => entry.name)).toEqual(['cli.js']);
    controller.fs.renameSync('/bin', '/tools');
    controller.fs.renameSync('/tools', '/bin');
  }
  controller.fs.rmSync('/bin', { recursive: true });
  expect(controller.fs.existsSync('/bin')).toBe(false);
});
