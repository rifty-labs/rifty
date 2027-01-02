// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. What stands at `node_modules/.bin/a`, the command of a
// `file:` directory `d` (`libs/d`), after each `npm install`: npm 11.21.3 beside rifty. Paths of rifty: `terminal` = its
// `npm` shell command in Node (tests/integration/fixtures/npm-beside-rifty.ts, not a browser; scripts run; that shell has
// no `ln`, so only rows without a link); `install()` = the API over a memory VFS, COI tier, scripts run by rifty's Shell.
import { dirname } from 'node:path';

const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
const { Shell } = await import(`${R}/packages/shell/src/index.ts`);
const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
  `${R}/packages/vfs/src/internal/index.ts`
);
const beside = await npmBesideRifty({});

type Files = Record<string, string>;
const project: Files = {
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { d: 'file:libs/d' },
  }),
};
const d = (bin: object, own: object = {}): Files => ({
  'libs/d/package.json': JSON.stringify({ name: 'd', version: '1.0.0', bin, ...own }),
  'libs/d/cli.js': '#!/usr/bin/env node\n',
});
const PREPARE = { scripts: { prepare: 'exit 0' } };
/** The files; at the command before the first install: a link to / a file of; how many installs. */
type Before = { link: string } | { file: string };
const CASES: [string, Files, Before, number][] = [
  [
    'link of the user into d itself (../d/none.js), no file there, no script',
    { ...project, ...d({ a: 'none.js' }) },
    { link: '../d/none.js' },
    2,
  ],
  [
    'link of the user into d itself (../d/none.js), no file there, d has prepare',
    { ...project, ...d({ a: 'none.js' }, PREPARE) },
    { link: '../d/none.js' },
    2,
  ],
  [
    'link of the user past d (../nowhere), no file there, no script',
    { ...project, ...d({ a: 'none.js' }) },
    { link: '../nowhere' },
    2,
  ],
  [
    'link of the user past d (../nowhere), no file there, d has prepare',
    { ...project, ...d({ a: 'none.js' }, PREPARE) },
    { link: '../nowhere' },
    2,
  ],
  [
    'file of the user, d has cli.js and a postinstall that exits 3',
    { ...project, ...d({ a: 'cli.js' }, { scripts: { postinstall: 'exit 3' } }) },
    { file: 'mine' },
    1,
  ],
];
const AT = 'node_modules/.bin/a';

async function npmRows(files: Files, before: Before, installs: number) {
  const p = await beside.npmProject();
  await p.write(files);
  const put = 'link' in before ? `ln -s ${before.link} ${AT}` : `echo ${before.file} > ${AT}`;
  const seen: string[] = [];
  for (let i = 1; i <= installs; i++) {
    // The fixture's npm reads npm's log of each line: the first line runs npm.
    const { code, output } = await p.run(
      `${i === 1 ? `mkdir -p node_modules/.bin && ${put}; ` : ''}npm install 2>&1`,
    );
    const at = (
      await p.run(`readlink ${AT} 2>/dev/null || cat ${AT} 2>/dev/null || echo none`)
    ).output
      .trim()
      .split('\n')
      .at(-1);
    const top = (await p.run('ls node_modules')).output.trim().replaceAll('\n', ' ');
    seen.push(
      `install ${i}: exit ${code}, .bin/a ${at}, node_modules: ${top || 'empty'}${/npm error code/.test(output) ? `, ${/npm error code \S+/.exec(output)![0]}` : ''}`,
    );
  }
  return seen;
}

async function terminalRows(
  tier: 'coi' | 'no-coi',
  files: Files,
  before: { file: string },
  installs: number,
) {
  const p = await beside.riftyProject(tier);
  await p.write({ ...files, [AT]: `${before.file}\n` });
  const seen: string[] = [];
  for (let i = 1; i <= installs; i++) {
    const { code, output } = await p.run('npm install 2>&1');
    const at = (await p.run(`cat ${AT} 2>/dev/null || echo none`)).output.trim();
    const top = (await p.run('ls node_modules')).output.trim().replaceAll('\n', ' ');
    seen.push(
      `install ${i}: exit ${code}, .bin/a ${at}, node_modules: ${top || 'empty'}${/npm error code/.test(output) ? `, ${/npm error code \S+/.exec(output)![0]}` : ''}`,
    );
  }
  return seen;
}

async function apiRows(files: Files, before: Before, installs: number) {
  const memory = createMemoryFs();
  const fileSystem = new LinkResolvingFsSync(memory.fsSync);
  const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
    await vfs.writeFile(`/w/${path}`, text);
  }
  await vfs.mkdir('/w/node_modules/.bin', { recursive: true });
  if ('link' in before) await vfs.symlink(before.link, `/w/${AT}`);
  else await vfs.writeFile(`/w/${AT}`, `${before.file}\n`);
  const scripts = {
    async run({
      command,
      path,
      env,
    }: { command: string; path: string; env: Record<string, string> }) {
      const {
        exitCode: code,
        stdout,
        stderr,
      } = await new Shell({ cwd: path, env: { ...env }, fileSystem, shName: 'sh' }).run(command);
      return { code, signal: null, stdout, stderr };
    },
    async rename(from: string, to: string) {
      fileSystem.renameSync(from, to);
    },
    remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
  };
  const seen: string[] = [];
  for (let i = 1; i <= installs; i++) {
    const end = await install({
      vfs,
      cwd: '/w',
      runtimeTier: 'coi',
      scripts,
      onSubstitution: () => {},
      registry: new RegistryClient({ baseUrl: beside.origin, maxRetries: 0 }),
    }).then(
      () => 'resolves',
      (error: Error & { code?: string }) => `rejects ${error.code ?? error.message}`,
    );
    const link = await vfs.readlink(`/w/${AT}`).catch(() => undefined);
    const text =
      link === undefined
        ? await vfs.readFileText(`/w/${AT}`).then(
            (t: string) => t.trim(),
            () => 'none',
          )
        : link;
    const top = await vfs.readdir('/w/node_modules').then(
      (all: { name: string }[]) => all.map((e) => e.name).join(' '),
      () => 'none',
    );
    seen.push(`install ${i}: ${end}, .bin/a ${text}, node_modules: ${top || 'empty'}`);
  }
  return seen;
}

try {
  for (const [name, files, before, installs] of CASES) {
    console.log([name, 'npm', ...(await npmRows(files, before, installs))].join(' | '));
    if ('file' in before)
      for (const tier of ['coi', 'no-coi'] as const)
        console.log(
          [
            name,
            `rifty terminal ${tier}`,
            ...(await terminalRows(tier, files, before, installs)),
          ].join(' | '),
        );
    console.log([name, 'rifty install()', ...(await apiRows(files, before, installs))].join(' | '));
  }
} finally {
  await beside.close();
}
