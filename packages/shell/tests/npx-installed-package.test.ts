import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

/** `npx <package>` of an installed package, beside the npm of this machine, offline. */

const PROGRAM = `#!/usr/bin/env node
console.log(process.argv[1].split('/').pop(), ...process.argv.slice(2), process.cwd().split('/').pop());
`;
/** Package → its `bin` field, and the names npm linked in `.bin`. */
const PACKAGES: Record<string, readonly [bin: unknown, linked: readonly string[], name?: string]> =
  {
    '@s/one': [{ uno: 'c.js' }, ['uno']],
    '@s/text': ['c.js', ['text']],
    '@s/named': [{ other: 'd.js', named: 'c.js' }, ['named', 'other']],
    '@s/many': [{ x1: 'c.js', x2: 'd.js' }, ['x1', 'x2']],
    '@s/alias': [{ first: 'c.js', second: './c.js' }, ['first', 'second']],
    '@s/unlinked': ['c.js', []],
    '@s/none': [undefined, []],
    '@s/empty': ['', []],
    '@s/renamed': ['c.js', ['renamed'], '@s/real'],
    plain: [{ tool: 'c.js' }, ['tool']],
    both: [{ both: 'c.js', more: 'd.js' }, ['both', 'more']],
  };
const LINES: readonly (readonly [cwd: string, line: string])[] = [
  ['', '@s/one a -b'],
  ['', '-- @s/one'],
  ['', '@s/text'],
  ['', '@s/named'],
  ['', '@s/many'],
  ['', '@s/alias'],
  ['', '@s/unlinked'],
  ['', '@s/none'],
  ['', '@s/empty'],
  ['', 'plain z'],
  ['', 'both'],
  ['deep/er', '@s/one up'],
];
/** npm asks the registry for these: another project's, a package under another name, none. */
const FETCHED = [
  ['nested', '@s/one'],
  ['', '@s/renamed'],
  ['', '@s/absent'],
] as const;

const files: Record<string, string> = {
  'package.json': '{"name":"root","private":true}',
  'nested/package.json': '{"name":"nested","private":true}',
  'deep/er/x': '',
};
const links: Record<string, string> = {};
for (const [name, [bin, linked, real]] of Object.entries(PACKAGES)) {
  files[`node_modules/${name}/package.json`] = JSON.stringify({
    name: real ?? name,
    version: '1.0.0',
    bin,
  });
  for (const file of ['c.js', 'd.js']) files[`node_modules/${name}/${file}`] = PROGRAM;
  for (const link of linked) links[`node_modules/.bin/${link}`] = `../${name}/c.js`;
}

const root = join(mkdtempSync(join(tmpdir(), 'rifty-npx-')), 'project');
afterAll(() => rmSync(dirname(root), { recursive: true, force: true }));
const { fsSync } = createMemoryFs();
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
  chmodSync(join(root, name), 0o755);
  fsSync.mkdirSync(dirname(`/project/${name}`), { recursive: true });
  fsSync.writeFileSync(`/project/${name}`, new TextEncoder().encode(text));
}
mkdirSync(join(root, 'node_modules/.bin'));
fsSync.mkdirSync('/project/node_modules/.bin', { recursive: true });
for (const [link, target] of Object.entries(links)) {
  symlinkSync(target, join(root, link));
  fsSync.writeFileSync(`/project/${link}`, new TextEncoder().encode(PROGRAM));
}

const native = (cwd: string, line: string) =>
  new Promise<string>((resolve) =>
    execFile(
      'npx',
      line.split(' '),
      {
        cwd: join(root, cwd),
        env: {
          PATH: process.env.PATH,
          HOME: dirname(root),
          npm_config_offline: 'true',
          npm_config_update_notifier: 'false',
        },
      },
      (error, stdout, stderr) => resolve(shown(error ? Number(error.code) : 0, stdout, stderr)),
    ),
  );
const rifty = async (cwd: string, line: string) => {
  const shell = new Shell({
    fileSystem: fsSync,
    cwd: `/project/${cwd}`,
    // What the program above prints: running it is the host's, not the shell's.
    execBin: async (path, args, ctx) => {
      ctx.stdout.write(`${[path, ...args, ctx.cwd].map((w) => w.split('/').pop()).join(' ')}\n`);
      return 0;
    },
  });
  const { exitCode, stdout, stderr } = await shell.run(`npx ${line}`);
  return shown(exitCode, stdout, stderr);
};
const shown = (code: number, stdout: string, stderr: string) =>
  `${code} ${stdout}${stderr
    .split('\n')
    .filter((text) => !text.includes('A complete log of this run'))
    .join('\n')}`.trimEnd();

it('npx <package> picks the program npm picks', async () => {
  const run = async (of: typeof rifty) =>
    Promise.all(LINES.map(async ([cwd, line]) => `${cwd}$ npx ${line}: ${await of(cwd, line)}`));
  const [expected, received] = await Promise.all([run(native), run(rifty)]);
  expect(expected[0]).toBe('$ npx @s/one a -b: 0 uno a -b project');
  expect(received).toEqual(expected);
}, 60_000);

it('refuses by name what npm would fetch', async () => {
  for (const [cwd, line] of FETCHED) {
    expect(await native(cwd, line), line).toContain('ENOTCACHED');
    expect(await rifty(cwd, line), line).toContain('Not implemented: shell.npx.acquire');
  }
}, 60_000);
