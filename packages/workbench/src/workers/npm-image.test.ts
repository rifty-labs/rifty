import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { buildNpmImage } from '../../../../tools/publishing/npm-image.mjs';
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
  const visit = (path: string) => {
    const host = join(prefix, path.slice('/usr/local/'.length));
    const stat = lstatSync(host);
    expect(image.lstatSync(path).mode, path).toBe(stat.mode & 0o7777);
    if (stat.isDirectory()) {
      const names = readdirSync(host)
        .filter((name) => name !== '__pycache__')
        .sort();
      expect(
        image
          .readdirSync(path)
          .map((e) => e.name)
          .sort(),
        path,
      ).toEqual(names);
      for (const name of names) visit(`${path}/${name}`);
    } else if (stat.isSymbolicLink()) {
      expect(image.readlinkSync(path), path).toBe(readlinkSync(host));
    } else
      expect(Buffer.from(image.readFileBytesSync(path)).equals(readFileSync(host)), path).toBe(
        true,
      );
  };
  visit(root);
  visit(`${bin}/npm`);
  visit(`${bin}/npx`);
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
