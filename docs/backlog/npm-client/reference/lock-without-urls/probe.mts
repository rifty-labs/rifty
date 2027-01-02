// pnpm exec tsx probe.mts record|eddy: a lock without `resolved`, npm 11.21.3 beside rifty, over one local registry.
// R: the script ran, -: not, w: warned. Set TMPDIR first, to a directory outside a checkout
// (docs/process/rules/temp-files.md): npm runs there, with a cache and a home of its own.
import type { AddressInfo } from 'node:net';
import { RegistryClient, install } from '../../../../../packages/npm-client/src/index.ts';
import { createMemoryFs } from '../../../../../packages/vfs/src/internal/index.ts';
import {
  installScriptHost,
  unreviewedScripts,
} from '../../../../../packages/workbench/src/glue/npm-install-scripts.ts';
import { createEddyServer } from '../../../../../services/eddy/src/index.ts';
import {
  type Outcome,
  npmBesideRifty,
} from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

if (!process.env.TMPDIR) throw new Error('TMPDIR is not set');
const fields = { scripts: { install: 'echo built > MARKER' }, hasInstallScript: true };
const SERVED: Readonly<Record<string, string>> = {
  std: 'std/-/std-1.0.0.tgz',
  moved: 'moved/-/moved-2.0.0.tgz',
  renamed: 'other/-/other-1.0.0.tgz',
  extra: 'extra/-/extra-1.0.0.tgz',
};
const both = await npmBesideRifty(
  {
    ...Object.fromEntries(['std', 'moved', 'renamed'].map((name) => [name, { '1.0.0': fields }])),
    extra: { '1.0.0': {} },
  },
  {},
  {},
  (name) => SERVED[name]!,
);
const manifest = (name: string, allowScripts?: object, more: object = {}) =>
  JSON.stringify({
    ...{ name: 'app', version: '1.0.0', dependencies: { [name]: '1.0.0', ...more } },
    allowScripts,
  });
const lockOf = async (name: string) => {
  const { own } = await both.npm(
    { 'package.json': manifest(name) },
    'npm install --package-lock-only',
  );
  return JSON.stringify(
    JSON.parse(own['package-lock.json']!, (key, value) => (key === 'resolved' ? undefined : value)),
  );
};
const seen = (name: string, { code, output, installed }: Outcome) =>
  `${code ? `E${code}` : ''}${`node_modules/${name}/MARKER` in installed ? 'R' : '-'}${
    /install-scripts {3}/.test(output) ? 'w' : ''
  }`;
const policies = (name: string): readonly (object | undefined)[] => [
  undefined,
  { [name]: false },
  { [`${name}@1.0.0`]: false },
  { [`${name}@9.0.0`]: false },
  { [name]: true, [`${name}@9.0.0`]: false },
];

/** `npm ci` writes the URLs into `node_modules/.package-lock.json`. */
async function record() {
  const lines = ['npm ci', 'rm package-lock.json', 'npm install', 'npm ci'];
  for (const [name, allowScripts] of [
    ['moved', { 'moved@1.0.0': false }],
    ['std', { std: true, 'std@9.0.0': false }],
  ] as const) {
    const files = {
      'package.json': manifest(name, allowScripts),
      'package-lock.json': await lockOf(name),
    };
    for (const [who, project] of [
      ['npm', await both.npmProject()],
      ['coi', await both.riftyProject('coi')],
      ['no-coi', await both.riftyProject('no-coi')],
    ] as const) {
      await project.write(files);
      const all: string[] = [];
      for (const line of lines) all.push(`${line}: ${seen(name, await project.run(line))}`);
      console.log(JSON.stringify(allowScripts), who, all.join(' | '));
    }
  }
}

/** One `npm install` after `extra` was added to package.json, with and without the Eddy server. */
async function eddy() {
  const server = createEddyServer({ registryBaseUrl: both.origin });
  await server.listen(0);
  const resolverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const rifty = async (
    name: string,
    files: Record<string, string>,
    allowScripts?: object,
    url?: string,
  ) => {
    const { vfs } = createMemoryFs();
    await vfs.mkdir('/w', { recursive: true });
    for (const [path, text] of Object.entries(files)) await vfs.writeFile(`/w/${path}`, text);
    const ran: string[] = [];
    const starter = {
      rename: () => {},
      remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
      toGuestPath: (path: string) => path,
    };
    const scripts = {
      ...installScriptHost(starter as never, { context: { env: {} } as never, allowScripts }),
      run: async ({ path }: { path: string }) => {
        ran.push(path);
        return { code: 0, signal: null, stdout: '', stderr: '' };
      },
    };
    const { source, installScripts = [] } = await install({
      ...{ vfs, cwd: '/w', runtimeTier: 'coi', scripts, onSubstitution: () => {} },
      registry: new RegistryClient({ baseUrl: both.origin, maxRetries: 0 }),
      ...(url && { resolverUrl: url }),
    });
    const warned = /install-scripts {3}/.test(unreviewedScripts(installScripts, allowScripts));
    return `${source} ${ran.includes(`/w/node_modules/${name}`) ? 'R' : '-'}${warned ? 'w' : ''}`;
  };
  try {
    for (const name of ['std', 'moved', 'renamed']) {
      const lock = await lockOf(name);
      for (const allowScripts of policies(name)) {
        const files = {
          'package.json': manifest(name, allowScripts, { extra: '1.0.0' }),
          'package-lock.json': lock,
        };
        const npm = seen(name, await both.npm(files, 'npm install'));
        const through = await rifty(name, files, allowScripts, resolverUrl);
        const without = await rifty(name, files, allowScripts);
        console.log(name, JSON.stringify(allowScripts), `npm ${npm} | ${through} | ${without}`);
      }
    }
  } finally {
    await server.close();
  }
}

try {
  await (process.argv[2] === 'eddy' ? eddy() : record());
} finally {
  await both.close();
}
