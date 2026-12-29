import { execFile } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MemoryFsSync, linkView, setWriteCount, writeCount } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NPM_IMAGE_PIN_HINT } from '../../../../tools/publishing/npm-image-pin.mjs';
import {
  buildNpmImage,
  editNpm,
  npmEdit,
  npmSource,
} from '../../../../tools/publishing/npm-image.mjs';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { fetchNpmImage, npmMount } from './npm-image.ts';

let image: Awaited<ReturnType<typeof fetchNpmImage>>['fs'];
const root = '/usr/local/lib/node_modules/npm';
const bin = '/usr/local/bin';
beforeAll(async () => {
  const data = buildNpmImage();
  const fetched = await fetchNpmImage(
    `data:application/octet-stream;base64,${data.toString('base64')}`,
    new AbortController().signal,
  ).catch((error: unknown) => {
    throw String(error).includes('digest mismatch')
      ? new Error(NPM_IMAGE_PIN_HINT, { cause: error })
      : error;
  });
  image = fetched.fs;
  // Prepares the input, checks no time: a loaded CI runner took over the default 10 s.
}, 65_000);
// Stock Node 24.16.0 bundles npm 11.13.0. Ask its real installer for the
// pinned 11.21.3 layout in an empty prefix, independent of local npm upgrades.
let prefix: string;
beforeAll(async () => {
  prefix = mkdtempSync(join(tmpdir(), 'rifty-npm-oracle-'));
  const archive = fileURLToPath(new URL(`../../../../${npmSource}`, import.meta.url));
  await promisify(execFile)(
    process.execPath,
    [
      join(dirname(process.execPath), 'npm'),
      'install',
      '-g',
      '--prefix',
      prefix,
      '--offline',
      '--no-update-notifier',
      '--ignore-scripts',
      archive,
    ],
    { cwd: prefix, env: { HOME: prefix }, timeout: 60_000 },
  );
}, 65_000);
afterAll(() => {
  if (prefix) rmSync(prefix, { recursive: true, force: true });
});
it('matches Node’s global npm 11.21.3 install in paths, modes, bytes and links, one call apart', () => {
  let files = 0;
  let links = 0;
  const visit = (path: string) => {
    const host = join(prefix, path.slice('/usr/local/'.length));
    const stat = lstatSync(host);
    expect(image.lstatSync(path).mode, path).toBe(stat.mode & 0o7777);
    if (stat.isDirectory()) {
      const names = readdirSync(host).sort();
      expect(
        image
          .readdirSync(path)
          .map((e) => e.name)
          .sort(),
        path,
      ).toEqual(names);
      for (const name of names) visit(`${path}/${name}`);
    } else if (stat.isSymbolicLink()) {
      links++;
      expect(image.readlinkSync(path), path).toBe(readlinkSync(host));
    } else {
      files++;
      const npms = readFileSync(host);
      const expected =
        path === `${root}/${npmEdit.file}`
          ? Buffer.from(npms.toString().replace(npmEdit.from, npmEdit.to))
          : npms;
      expect(Buffer.from(image.readFileBytesSync(path)).equals(expected), path).toBe(true);
    }
  };
  visit(root);
  visit(bin);
  expect({ files, links }).toEqual({ files: 1944, links: 11 });
});
it('stops the build when npm no longer has the call it edits, or has it twice', () => {
  const text = (body: string) => () => editNpm(npmEdit.file, Buffer.from(body));
  expect(String(text(`a(${npmEdit.from})`)())).toBe(`a(${npmEdit.to})`);
  for (const changed of ['', `${npmEdit.from};${npmEdit.from}`])
    expect(text(changed)).toThrow(/is not once in/);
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
it('mounts under a read-only prefix without adding project or recovery entries', () => {
  const store = createInstallClaimFs(new MemoryFsSync()).fs;
  const project = createNoCoiProjectFs(store);
  const release = project.activate({ root: '/', readonlyPaths: ['/usr'] });
  project.mount(npmMount(store, image));
  const view = linkView(project.fs);
  expect(view.readdirSync('/').map((e) => e.name)).toContain('usr');
  expect(view.statSync(bin).isDirectory).toBe(true);
  expect(view.readdirSync(bin).map((e) => e.name)).toEqual(['npm', 'npx']);
  expect(() => view.writeFileSync(`${bin}/tool`, new Uint8Array())).toThrow(
    expect.objectContaining({ code: 'EROFS' }),
  );
  expect(store.existsSync('/usr')).toBe(false);
  expect(project.effects()).toBe('no');
  release();
  project.activate({ root: '/' });
  view.writeFileSync(`${bin}/tool`, new Uint8Array([7]));
  expect(store.readFileBytesSync(`${bin}/tool`)).toEqual(new Uint8Array([7]));
  expect(view.readdirSync('/usr/local').map((e) => e.name)).toEqual(['bin', 'lib']);
  expect(store.existsSync('/usr/local/lib')).toBe(false);
  expect(project.effects()).toBe('yes');
});

it('keeps virtual directories out of storage on no-op mkdir and failed mutations', () => {
  const raw = new MemoryFsSync();
  const store = createInstallClaimFs(raw).fs;
  store.loadFixture({ '/keep': 'unchanged' });
  const snapshot = () => {
    const entries: unknown[] = [];
    raw.describe((entry) => entries.push(structuredClone(entry)));
    return entries;
  };
  const before = snapshot();
  const project = createNoCoiProjectFs(store);
  project.mount(npmMount(store, image));
  const view = linkView(project.fs);
  const release = project.activate({ root: '/' });
  view.mkdirSync(bin, { recursive: true });
  expect.soft(project.effects()).toBe('no');
  expect.soft(snapshot()).toEqual(before);
  const missing = `${bin}/missing`;
  const data = new Uint8Array([1]);
  for (const [code, change] of [
    ['EEXIST', () => view.mkdirSync(bin, {})],
    ['EROFS', () => view.writeFileSync(`${bin}/npm`, data)],
    ['EEXIST', () => view.symlinkSync('/elsewhere', bin)],
    ['EISDIR', () => view.writeFileSync(bin, data)],
    ['ENOENT', () => view.chmodSync(missing, 0o755)],
    ['ENOENT', () => view.lutimesSync(missing, 1, 2)],
    ['ENOENT', () => view.utimes(missing, 1, 2)],
    ['ENOENT', () => view.writeFileRangeSync(missing, data, 0)],
    ['ENOENT', () => view.renameSync('/missing', missing)],
    ['ENOENT', () => view.copyFileSync('/missing', missing)],
    ['EISDIR', () => view.copyFileSync(root, missing)],
    ['ENOENT', () => view.copyFileSync(missing, missing)],
    ['ENOENT', () => view.cpSync('/missing', missing)],
    ['ENOENT', () => view.rmSync(missing, {})],
    ['EROFS', () => view.renameSync('/keep', `${bin}/npm`)],
    ['EROFS', () => project.fs.loadFixture({ [`${bin}/npx`]: 'refused' })],
    [
      'EPERM',
      () => view.writeFileSync('/usr/local/lib/node_modules/.rifty-install-stamp.json', data),
    ],
  ] as const) {
    expect(change).toThrow(expect.objectContaining({ code }));
    expect.soft(snapshot()).toEqual(before);
  }
  release();
  view.chmodSync(bin, 0o700);
  expect(store.statSync(bin).mode).toBe(0o700);
});

it('backs a virtual parent on the first successful sibling creation', () => {
  const target = `${bin}/tool`;
  for (const op of ['write', 'mkdir', 'symlink', 'rename', 'copyFile', 'cp'] as const) {
    const store = createInstallClaimFs(new MemoryFsSync()).fs;
    store.loadFixture({ '/source': 'content' });
    const project = createNoCoiProjectFs(store);
    project.mount(npmMount(store, image));
    const view = linkView(project.fs);
    const create = {
      write: () => view.writeFileSync(target, new TextEncoder().encode('content')),
      mkdir: () => view.mkdirSync(target, {}),
      symlink: () => view.symlinkSync('/source', target),
      rename: () => view.renameSync('/source', target),
      copyFile: () => view.copyFileSync('/source', target),
      cp: () => view.cpSync('/source', target),
    };
    create[op]();
    expect(
      store.readdirSync(bin).map((entry) => entry.name),
      op,
    ).toEqual(['tool']);
    if (op === 'mkdir') expect(view.statSync(target).isDirectory).toBe(true);
    else expect(new TextDecoder().decode(view.readFileBytesSync(target)), op).toBe('content');
  }
});

it('the same link view protects the mounted image and twin receipts before and after mount', () => {
  const store = createInstallClaimFs(new MemoryFsSync()).fs;
  const project = createNoCoiProjectFs(store);
  const view = linkView(project.fs);
  const dir = `${TWIN_CACHE_PREFIX}scope+@rollup+wasm-node@4.63.1`;
  const receipt = `${dir}/.rifty-twin-ready.json`;
  store.loadFixture({ [receipt]: 'verified' });
  view.symlinkSync(dir, '/cache');
  view.symlinkSync(root, '/cli');
  const writeReceipt = () => view.writeFileSync('/cache/.rifty-twin-ready.json', new Uint8Array());
  expect(writeReceipt).toThrow(expect.objectContaining({ code: 'EROFS' }));
  project.mount(npmMount(store, image));
  const release = project.activate({ root: '/' });
  try {
    for (const path of ['/cache/.rifty-twin-ready.json', '/cli/package.json']) {
      expect(view.statSync(path).isFile).toBe(true);
      expect(() => view.writeFileSync(path, new Uint8Array())).toThrow(
        expect.objectContaining({ code: 'EROFS' }),
      );
      expect(() => view.copyFileSync(`${bin}/npm`, path)).toThrow(
        expect.objectContaining({ code: 'EROFS' }),
      );
    }
    expect(() => view.renameSync(dir, '/unprotected')).toThrow(
      expect.objectContaining({ code: 'EROFS' }),
    );
    expect(() => view.rmSync('/usr/local', { recursive: true })).toThrow(
      expect.objectContaining({ code: 'EROFS' }),
    );
    expect(new TextDecoder().decode(view.readFileBytesSync(receipt))).toBe('verified');
    expect(project.effects()).toBe('no');
  } finally {
    release();
  }
});

it('externalNpm resolves the mounted commands and still checks project admission', async () => {
  const store = createInstallClaimFs(new MemoryFsSync()).fs;
  const project = createNoCoiProjectFs(store);
  const fs = linkView(project.fs);
  project.mount(npmMount(store, image));
  const run = async (command: string, allowedCommands: string[]) => {
    let stdout = '';
    let stderr = '';
    const result = await runNoCoiProjectCommand(
      {
        project: { root: '/', allowedCommands },
        cwd: '/',
        env: { PATH: '/usr/local/bin:/usr/bin' },
        command,
      },
      new AbortController().signal,
      {
        fs,
        externalNpm: true,
        flush: async () => 'memory',
        effects: project.effects,
        onOutput(chunk, stream) {
          if (stream === 'stdout') stdout += chunk;
          else stderr += chunk;
        },
      },
    );
    return { ...result, stdout, stderr };
  };
  expect(await run('which npm npx', ['which'])).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: '/usr/local/bin/npm\n/usr/local/bin/npx\n',
    stderr: '',
  });
  const denied = await run('npm --version', ['which']);
  // A top-level refusal precedes process creation. The npm script case exits through sh.
  expect(denied).toMatchObject({
    status: 'failed',
    exitCode: null,
    stdout: '',
    stderr: '',
    error: { code: 'EACCES', message: 'Command is prohibited: npm' },
  });
});

it('a mounted image moves the count a poll of fs.watch asks for: nothing is written (ADR-0701)', () => {
  setWriteCount(() => 0);
  const store = new MemoryFsSync();
  const project = createNoCoiProjectFs(store);
  const before = writeCount();
  project.mount(npmMount(store, image));
  expect(writeCount()).not.toBe(before);
  setWriteCount(() => null);
});
