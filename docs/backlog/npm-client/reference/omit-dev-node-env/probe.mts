import { createMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import { localNpxContext } from '../../../../../packages/workbench/src/glue/npm-npx.ts';
// pnpm exec tsx probe.mts: npm 11.21.3 beside rifty's npm. First the NODE_ENV of what a command starts, the caller's
// being `test`; then what `npm install` leaves. A setting is a line of the project's .npmrc unless it says otherwise.
import { npmBesideRifty } from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

type Files = Record<string, string>;
const names = ['plain', 'dev', 'opt'];
const beside = await npmBesideRifty(Object.fromEntries(names.map((n) => [n, { '1.0.0': {} }])));
const rc = (...lines: string[]): Files => ({ '.npmrc': `${lines.join('\n')}\n` });
const user = (...lines: string[]): Files => ({ 'user.npmrc': `${lines.join('\n')}\n` });
const global = (...lines: string[]): Files => ({ 'global.npmrc': `${lines.join('\n')}\n` });
const PLACES =
  'npm_config_userconfig=$PWD/user.npmrc npm_config_globalconfig=$PWD/global.npmrc NODE_ENV=test';
type Outcome = Awaited<ReturnType<typeof beside.npm>>;
/** npm throws before it has a directory for its logs, and the fixture finds none: exit 1. */
const npm = async (files: Files, line: string, show: (outcome: Outcome) => string) => {
  try {
    return show(await beside.npm(files, line));
  } catch (error) {
    if (String((error as { path?: string }).path).endsWith('-logs')) return 'exit 1';
    throw error;
  }
};
const both = async (files: Files, line: string, show: (outcome: Outcome) => string) => {
  const [coi, noCoi] = await Promise.all(
    (['coi', 'no-coi'] as const).map(async (tier) => show(await beside.riftyOn(tier)(files, line))),
  );
  return coi === noCoi ? coi! : `${coi} (coi), ${noCoi} (no-coi)`;
};
const print = (...cells: string[]) => console.log(`| ${cells.join(' | ')} |`);

const SEEN = 'echo "$NODE_ENV" >> seen';
const events = ['e', 'test', 'start', 'stop', 'restart', 'postinstall'];
const scripts = Object.fromEntries(events.map((event) => [event, SEEN]));
const app = { 'package.json': JSON.stringify({ name: 'app', version: '1.0.0', scripts }) };
const seen = ({ code, own }: Outcome) => (code === 0 ? own.seen!.trim() : `exit ${code}`);
const RUN: [title: string, files: Files, line?: string][] = [
  ['nothing', {}],
  ['`omit=dev`', rc('omit=dev')],
  ['`omit=dev` of the user', user('omit=dev')],
  ['`omit=dev`, global', global('omit=dev')],
  ['`npm_config_omit=dev`', {}, 'npm_config_omit=dev npm run e'],
  ['`--omit=dev`', {}, 'npm run e --omit=dev'],
  ['`production=true`', rc('production=true')],
  ['`only=prod`', rc('only=prod')],
  ['`omit=optional`', rc('omit=optional')],
  ['`omit=dev`, `include=dev`', rc('omit=dev', 'include=dev')],
  ['`omit=dev`, `also=dev`', rc('omit=dev', 'also=dev')],
  ['`omit=dev`, `dev=true`', rc('omit=dev', 'dev=true')],
  ['`omit=dev`, `production=false`', rc('omit=dev', 'production=false')],
  ['`omit=dev` over `include=dev` of the user', { ...rc('omit=dev'), ...user('include=dev') }],
  [
    '`omit=dev`, `include=optional` over `include=dev` of the user',
    { ...rc('omit=dev', 'include=optional'), ...user('include=dev') },
  ],
  ['`omit=dev` below `--include=dev`', rc('omit=dev'), 'npm run e --include=dev'],
  [
    '`production=true` below `--production=false`',
    rc('production=true'),
    'npm run e --production=false',
  ],
  ['`production=0`', rc('production=0')],
  ['`omit=dev`, `dev=0`', rc('omit=dev', 'dev=0')],
  ['`omit=dev`, `also=devx`', rc('omit=dev', 'also=devx')],
  ['`omit=null`', rc('omit=null')],
  ['`omit=true`', rc('omit=true')],
  ['`[only]`', rc('[only]')],
  ['`only[]=prod`, `[only.0]`', rc('only[]=prod', '[only.0]')],
  ['`omit=dev`, `also[]=\'["dev"]\'`', rc('omit=dev', `also[]='["dev"]'`)],
  ['`production=true`, `include=dev`', rc('production=true', 'include=dev')],
  [
    '`production=true`, `include=dev`, `scope=@foo`',
    rc('production=true', 'include=dev', 'scope=@foo'),
  ],
  [
    '`production=true`, `include=dev`, `scope=foo`',
    rc('production=true', 'include=dev', 'scope=foo'),
  ],
  ['`production=0`, `include=dev`, `scope=foo`', rc('production=0', 'include=dev', 'scope=foo')],
  ['`only=prod`, `include=dev`, `scope=foo`', rc('only=prod', 'include=dev', 'scope=foo')],
  ['`omit=dev`, `include=dev`, `scope=foo`', rc('omit=dev', 'include=dev', 'scope=foo')],
  [
    '`production=true`, `include=dev`, `location=user`',
    rc('production=true', 'include=dev', 'location=user'),
  ],
  ...['npm test', 'npm start', 'npm stop', 'npm restart'].map((line): [string, Files, string] => [
    `\`omit=dev\`: \`${line}\``,
    rc('omit=dev'),
    line,
  ]),
  // An install of rifty's refuses `omit`: put back from above, it goes on.
  [
    '`omit=dev` below `npm_config_include=dev`: `npm install`',
    rc('omit=dev'),
    'npm_config_include=dev npm install',
  ],
  ...[['production=true'], ['production=0'], ['only=prod']].flatMap((first) =>
    ['scope=foo', 'location=user'].map((last): [string, Files, string] => [
      `\`${first}\`, \`include=dev\`, \`${last}\`: \`npm install\``,
      rc(...first, 'include=dev', last),
      'npm install',
    ]),
  ),
];
print('Settings', 'npm', 'rifty');
for (const [title, own, line = 'npm run e'] of RUN) {
  const files = { ...app, ...own };
  const placed = `unset npm_config_audit; export ${PLACES}; ${line}`;
  print(title, await npm(files, placed, seen), await both(files, placed, seen));
}

// npm's own npx, not the host's; rifty's, by the environment it gives a program.
const BIN = `#!/bin/sh\n${SEEN}\n`;
const probe = {
  'node_modules/probe/package.json': '{"name":"probe","bin":{"probe":"cli.sh"}}',
  'node_modules/probe/cli.sh': BIN,
  'node_modules/.bin/probe': BIN,
};
const NPX = 'node "$(dirname "$(command -v npm)")/../package/bin/npx-cli.js" probe';
for (const lines of [[], ['omit=dev'], ['production=true']]) {
  const files = { ...app, ...probe, ...rc(...lines) };
  const line = `chmod +x node_modules/.bin/probe; NODE_ENV=test ${NPX}`;
  const { vfs } = createMemoryFs();
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(`/project/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
    await vfs.writeFile(`/project/${path}`, text);
  }
  const quiet = { write() {} };
  const context = { cwd: '/project', env: { NODE_ENV: 'test' }, stdout: quiet, stderr: quiet };
  const given = await localNpxContext(
    vfs,
    context as unknown as Parameters<typeof localNpxContext>[1],
    'probe',
    '/project/node_modules/.bin',
    false,
  );
  const rifty = typeof given === 'object' ? String(given.env.NODE_ENV) : `exit ${given}`;
  print(
    `${lines.map((l) => `\`${l}\``).join() || 'nothing'}: \`npx probe\``,
    await npm(files, line, seen),
    rifty,
  );
}

const needs = {
  dependencies: { plain: '1.0.0' },
  devDependencies: { dev: '1.0.0' },
  optionalDependencies: { opt: '1.0.0' },
};
const project = { 'package.json': JSON.stringify({ name: 'app', version: '1.0.0', ...needs }) };
const left = ({ code, output, installed }: Outcome) => {
  if (code === 0)
    return names.filter((n) => installed[`node_modules/${n}/package.json`]).join(', ');
  const refused = /does not do the setting '(\w+)'/.exec(output)?.[1];
  const last = output.trim().split('\n').at(-1)!;
  return refused ? `refuses \`${refused}\`` : `exit ${code}, ${last}`;
};
const INSTALL = [
  ...[['omit=dev'], ['production=true'], ['production=0'], ['omit=dev', 'production=0']],
  ...[
    ['omit=dev', 'production=undefined'],
    ['omit=optional', 'optional=1'],
  ],
  ...[['omit=optional', 'optional=foo'], ['optional=0'], ['optional=undefined']],
  ...[
    ['omit=dev', 'dev=0'],
    ['omit=dev', 'also=devx'],
  ],
  ...[['omit=null'], ['omit=false'], ['include=null'], ['include=false']],
  ...[['omit=true'], ['omit'], ['[omit]'], ['include=true'], ['[only]']],
  ...['scope=foo', 'location=user'].flatMap((last) => [
    ...[
      ['production=0', last],
      ['optional=0', last],
      ['omit=optional', 'optional=1', last],
    ],
  ]),
];
console.log();
print('Settings', 'npm', 'rifty');
for (const lines of INSTALL) {
  const files = { ...project, ...rc(...lines) };
  const line = 'unset npm_config_audit; npm install';
  const title = lines.map((l) => `\`${l}\``).join(', ');
  print(title, await npm(files, line, left), await both(files, line, left));
}
await beside.close();
