import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, expect, it } from 'vitest';
import { Shell, type ShellCommand, type ShellOptions } from '../src/index.ts';

/** `npx <package>` of an installed package, beside the npm of this machine, offline. */

const program = (name: string) => `#!/usr/bin/env node
// ${name}
console.log(process.argv[1].split('/').pop(), '${name}', ...process.argv.slice(2), process.cwd().split('/').pop());
`;
/** Package → its `bin` field, what npm linked in `.bin`, and the name in its manifest. */
const PACKAGES: Record<
  string,
  readonly [bin: unknown, linked: Readonly<Record<string, string>>, name?: string]
> = {
  '@s/one': [{ uno: 'c.js' }, { uno: 'c.js' }],
  '@s/text': ['c.js', { text: 'c.js' }],
  '@s/named': [
    { other: 'd.js', named: 'c.js' },
    { named: 'c.js', other: 'd.js' },
  ],
  '@s/many': [
    { x1: 'c.js', x2: 'd.js' },
    { x1: 'c.js', x2: 'd.js' },
  ],
  '@s/alias': [
    { first: 'c.js', second: './c.js' },
    { first: 'c.js', second: 'c.js' },
  ],
  '@s/unlinked': ['c.js', {}],
  '@s/none': [undefined, {}],
  '@s/empty': ['', {}],
  '@s/keyed': [{ '@s/keyed': 'c.js' }, { keyed: 'c.js' }],
  '@s/blank': [{ kept: 'c.js', gone: '' }, { kept: 'c.js' }],
  '@s/list': [['./c.js'], { 'c.js': 'c.js' }],
  '@s/colon': [
    { 'x:y': 'dir:c.js', z: 'dir/c.js' },
    { y: 'c.js', z: 'c.js' },
  ],
  '@s/back': [['.\\c.js'], { 'c.js': 'c.js' }],
  '@s/clash': [
    { '@s/first': 'c.js', first: 'd.js', more: 'c.js' },
    { first: 'c.js', more: 'c.js' },
  ],
  '@s/path': [{ './a/../dotted': 'c.js' }, { dotted: 'c.js' }],
  '@s/renamed': ['c.js', { renamed: 'c.js' }, '@s/real'],
  plain: [{ tool: 'c.js' }, { tool: 'c.js' }],
  // `.bin/both` is another package's.
  both: [{ mine: 'c.js' }, { mine: 'c.js' }],
  other: [{ both: 'd.js' }, { both: 'd.js' }],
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
  ['', '@s/keyed'],
  ['', '@s/blank'],
  ['', '@s/list'],
  ['', '@s/path'],
  ['', '@s/colon'],
  ['', '@s/back'],
  ['', '@s/clash'],
  ['bare/in', '@s/inner'],
  // A link to it: npm starts from the directory itself.
  ['shortcut', '@s/inner'],
  ['shortcut', 'inner'],
  ['', 'plain z'],
  ['', 'both'],
  ['deep/er', '@s/one up'],
];
/** npm asks the registry for these: another project's, a package under another name, none. */
const FETCHED = [
  ['nested', '@s/one'],
  ['', '@s/renamed'],
  ['', '@s/absent'],
  ['', '@s/broken'],
] as const;

const files: Record<string, string> = {
  'package.json': '{"name":"root","private":true}',
  'nested/package.json': '{"name":"nested","private":true}',
  'deep/er/x': '',
  // No package.json there; `bin` wins over `directories.bin`.
  'bare/in/x': '',
  'bare/node_modules/@s/inner/package.json':
    '{"name":"@s/inner","version":"1.0.0","bin":"c.js","directories":{"bin":"bin"}}',
  'bare/node_modules/@s/inner/c.js': program('inner'),
  // Its own program has the name of a dependency.
  'own/package.json': '{"name":"own","version":"1.0.0","bin":{"zed":"r.js"}}',
  'own/r.js': program('own'),
  'own/node_modules/zed/package.json': '{"name":"zed","version":"1.0.0","bin":{"other":"c.js"}}',
  'own/node_modules/zed/c.js': program('zed'),
  'node_modules/@s/broken/package.json': '{',
  'node_modules/@s/folder/package.json':
    '{"name":"@s/folder","version":"1.0.0","directories":{"bin":"bin"}}',
  'node_modules/@s/folder/bin/inside': program('inside'),
};
const links: Record<string, string> = {
  'node_modules/.bin/inside': '../@s/folder/bin/inside',
  'bare/node_modules/.bin/inner': '../@s/inner/c.js',
  'own/node_modules/.bin/other': '../zed/c.js',
};
for (const [name, [bin, linked, real]] of Object.entries(PACKAGES)) {
  files[`node_modules/${name}/package.json`] = JSON.stringify({
    name: real ?? name,
    version: '1.0.0',
    bin,
  });
  for (const file of ['c.js', 'd.js'])
    files[`node_modules/${name}/${file}`] = program(`${name}/${file}`);
  for (const [link, file] of Object.entries(linked))
    links[`node_modules/.bin/${link}`] = `../${name}/${file}`;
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
for (const [link, target] of Object.entries(links)) {
  mkdirSync(dirname(join(root, link)), { recursive: true });
  symlinkSync(target, join(root, link));
  fsSync.mkdirSync(dirname(`/project/${link}`), { recursive: true });
  fsSync.writeFileSync(
    `/project/${link}`,
    new TextEncoder().encode(files[join(dirname(link), target)]),
  );
}

symlinkSync('bare/in', join(root, 'shortcut'));
fsSync.symlinkSync('bare/in', '/project/shortcut');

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
const rifty = async (cwd: string, line: string, options: ShellOptions = {}) => {
  const shell = new Shell({
    ...options,
    fileSystem: fsSync,
    cwd: `/project/${cwd}`,
    // What the program above prints: running it is the host's, not the shell's.
    execBin: async (path, args, ctx) => {
      const text = new TextDecoder().decode(fsSync.readFileBytesSync(path));
      const [bin, dir] = [path, ctx.cwd].map((place) => place.split('/').pop());
      ctx.stdout.write(`${[bin, text.split('\n')[1]?.slice(3), ...args, dir].join(' ')}\n`);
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
  expect(expected[0]).toBe('$ npx @s/one a -b: 0 uno @s/one/c.js a -b project');
  expect(received).toEqual(expected);
}, 60_000);

it('refuses by name what npm would fetch', async () => {
  for (const [cwd, line] of FETCHED) {
    expect(await native(cwd, line), line).toContain('ENOTCACHED');
    expect(await rifty(cwd, line), line).toContain('Not implemented: shell.npx.acquire');
  }
}, 60_000);

it('the host policy judges the program, whatever the package is called', async () => {
  const only =
    (...allowed: string[]) =>
    (name: string) => {
      if (!allowed.includes(name)) throw new Error(`prohibited: ${name}`);
    };
  const run = (line: string, ...allowed: string[]) =>
    rifty('', line, { assertCommand: only('npx', ...allowed) });
  expect(await run('plain', 'tool')).toContain('0 tool');
  expect(await run('@s/one', 'uno')).toContain('0 uno');
  expect(await run('@s/one', '@s/one')).toContain('prohibited: uno');
  expect(await run('@s/path', './a/../dotted')).toContain('prohibited: dotted');
  expect(await run('absent')).toContain('prohibited: absent');
  const judged: string[] = [];
  await rifty('', '@s/one', { assertCommand: (name) => void judged.push(name) });
  expect(judged).toEqual(['npx', 'uno']);
});

it("npm's own npx gets only what this one has no program for", async () => {
  const asked: string[] = [];
  const npxPackages: ShellCommand = async (args) => {
    asked.push(args.join(' '));
    return 0;
  };
  for (const line of ['@s/one', 'plain', '@s/folder', '@s/broken', '@s/absent', '@s/one@1'])
    await rifty('', line, { npxPackages });
  await rifty('own', 'zed', { npxPackages });
  expect(asked).toEqual(['@s/folder', '@s/broken', '@s/absent', '@s/one@1', 'zed']);
  expect(await native('own', 'zed')).toBe('0 zed own own');
  expect(await native('', '@s/folder')).toBe('0 inside inside project');
  expect(await rifty('', '@s/folder')).toContain('Not implemented: shell.npx.directories-bin');
}, 60_000);
