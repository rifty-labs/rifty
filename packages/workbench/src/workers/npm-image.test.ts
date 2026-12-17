import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { buildNpmImage, npmSource } from '../../../../tools/publishing/npm-image.mjs';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { fetchNpmImage, npmMount } from './npm-image.ts';

let image: Awaited<ReturnType<typeof fetchNpmImage>>;
const root = '/usr/local/lib/node_modules/npm';
const bin = '/usr/local/bin';
beforeAll(async () => {
  const data = buildNpmImage();
  image = await fetchNpmImage(
    `data:application/octet-stream;base64,${data.toString('base64')}`,
    new AbortController().signal,
  );
});
it('ships Node’s own npm with its exact executable modes, bytes and links', () => {
  const prefix = dirname(dirname(process.execPath));
  // The pinned archive defines shipped paths. Installed Node trees can acquire a
  // host .npmrc or node-gyp __pycache__ directories. Neither belongs in the guest.
  const archive = fileURLToPath(new URL(`../../../../${npmSource}`, import.meta.url));
  const files = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trimEnd().split('\n');
  const links = readdirSync(join(prefix, 'lib/node_modules/npm/node_modules/.bin'));
  expect(files).toHaveLength(1944);
  expect(links).toHaveLength(9);
  const expected = new Set([
    ...files.map((name) => name.replace(/^package\//, `${root}/`)),
    ...links.map((name) => `${root}/node_modules/.bin/${name}`),
    `${bin}/npm`,
    `${bin}/npx`,
  ]);
  for (const path of expected) {
    if (path.startsWith(`${root}/`)) expected.add(dirname(path));
  }
  const visit = (path: string) => {
    expect(expected.delete(path), path).toBe(true);
    const host = join(prefix, path.slice('/usr/local/'.length));
    const stat = lstatSync(host);
    expect(image.lstatSync(path).mode, path).toBe(stat.mode & 0o7777);
    if (stat.isDirectory()) {
      for (const { name } of image.readdirSync(path)) visit(`${path}/${name}`);
    } else if (stat.isSymbolicLink()) {
      expect(image.readlinkSync(path), path).toBe(readlinkSync(host));
    } else
      expect(Buffer.from(image.readFileBytesSync(path)).equals(readFileSync(host)), path).toBe(
        true,
      );
  };
  visit(root);
  for (const { name } of image.readdirSync(bin)) visit(`${bin}/${name}`);
  expect([...expected]).toEqual([]);
});
it('protects the whole image including indirect writes and destructive ancestor operations', () => {
  const store = createInstallClaimFs(new MemoryFsSync()).fs;
  const project = createNoCoiProjectFs(store);
  project.mount(npmMount(store, image));
  const view = linkView(project.fs);
  const cli = `${bin}/npm`;
  const data = new Uint8Array([0]);
  view.symlinkSync(root, '/through');
  view.writeFileSync('/outside', data);
  for (const change of [
    () => view.writeFileSync('/through/new', data),
    () => view.writeFileRangeSync(cli, data, 0),
    () => view.chmodSync(cli, 0),
    () => view.copyFileSync('/outside', `${root}/package.json`),
    () => view.renameSync('/outside', cli),
    () => view.renameSync('/usr/local', '/other'),
    () => view.rmSync('/usr', { recursive: true }),
    () => view.rmSync(`${bin}/npx`, {}),
    () => view.rmSync(`${root}/node_modules/.bin/semver`, {}),
    () => view.lutimesSync(cli, 1, 2),
  ])
    expect(change).toThrow(expect.objectContaining({ code: 'EROFS' }));
  view.copyFileSync(cli, `${bin}/copy`);
  expect(view.readFileBytesSync(`${bin}/copy`)).toEqual(view.readFileBytesSync(cli));
  expect(view.readdirSync(bin).map((e) => e.name)).toEqual(['copy', 'npm', 'npx']);
  expect(store.readdirSync(bin).map((e) => e.name)).toEqual(['copy']);
  expect(store.existsSync(root)).toBe(false);
});
it('does not hide an existing global npm', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(root, { recursive: true });
  expect(() => npmMount(store, image)).toThrow(/already exists/);
});
