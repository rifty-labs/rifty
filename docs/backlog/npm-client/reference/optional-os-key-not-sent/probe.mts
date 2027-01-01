// pnpm exec tsx probe.mts: npm 11.21.3 with the key and without it beside rifty's npm, over one local registry where
// `@acme/closed` answers 404 without the key. `npm install`, then `npm install <the optional package>`.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  npmBesideRifty,
  tarballOf,
} from '../../../../../tests/integration/fixtures/npm-beside-rifty.ts';

const closed = { '@acme/closed': '1.0.0' };
const version = (fields: object) => ({ '1.0.0': fields });
const serve = async (answer: Parameters<typeof createServer>[1]) => {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, at: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};
const archives = await serve(async (_request, response) =>
  response.end(await tarballOf({ name: 'y', version: '1.0.0' })),
);
// As a registry without CORS: what `fetch` asks is cut off, what npm asks is answered.
const noCors = await serve(async ({ headers, url }, response) => {
  if (headers['sec-fetch-mode']) return void response.destroy();
  const x = { name: '@corp/x', version: '1.0.0' };
  if (url!.endsWith('.tgz')) return void response.end(await tarballOf(x));
  const dist = { tarball: `http://${headers.host}/x.tgz` };
  const versions = version({ ...x, dist });
  response.end(JSON.stringify({ name: x.name, 'dist-tags': { latest: '1.0.0' }, versions }));
});

/** The optional package, by what the record calls it. */
const packages: Record<string, readonly [name: string, fields: object, beside?: object]> = {
  'no `os`': ['plain-one', { dependencies: closed }],
  '`os: ["linux"]`': ['linux', { os: ['linux'], dependencies: closed }],
  '`os: ["!win32"]`': ['not-win', { os: ['!win32'], dependencies: closed }],
  '`os: ["win32"]`': ['win', { os: ['win32'], dependencies: closed }],
  'no `os`, and one from a registry without CORS': [
    'cors',
    { dependencies: { ...closed, '@corp/x': '1.0.0' } },
  ],
  '`os: ["linux"]`, and one of `os: ["win32"], cpu: ["x64"]`': [
    'native',
    { os: ['linux'], dependencies: { ...closed, 'win-x64': '1.0.0' } },
  ],
  'no `os`, and `y` by its address; beside it one that needs `y@^99`': [
    'address',
    { dependencies: { ...closed, y: `${archives.at}/y.tgz` } },
    { none: '1.0.0' },
  ],
};
const beside = await npmBesideRifty(
  {
    ...{ '@acme/closed': version({}), y: version({}) },
    'win-x64': version({ os: ['win32'], cpu: ['x64'] }),
    none: version({ dependencies: { y: '^99.0.0' } }),
    ...Object.fromEntries(Object.values(packages).map(([name, fields]) => [name, version(fields)])),
  },
  {},
  { '@acme/closed': 404 },
);
const key = ['//registry.npmjs.org/', `${beside.origin.replace('http:', '')}/`]
  .map((at) => `${at}:_authToken=secret\n`)
  .join('');
const own = `@corp:registry=${noCors.at}/\n`;
try {
  for (const [title, [name, , more]] of Object.entries(packages))
    for (const line of ['npm install', `npm install ${name}`]) {
      const files = (npmrc: string) => ({
        'package.json': JSON.stringify({
          ...{ name: 'app', version: '1.0.0' },
          optionalDependencies: { [name]: '1.0.0', ...more },
        }),
        '.npmrc': npmrc + own,
      });
      console.log(`${title}: ${line}`);
      for (const [who, run, npmrc] of [
        ['npm, key', beside.npm, key],
        ['npm, no key', beside.npm, ''],
        ['rifty coi', beside.riftyOn('coi'), key],
        ['rifty no-coi', beside.riftyOn('no-coi'), key],
      ] as const) {
        const said: string[] = [];
        const { warn } = console;
        console.warn = (text) => void said.push(String(text));
        const { code, output, installed } = await run(files(npmrc), `${line} 2>&1 >/dev/null`);
        console.warn = warn;
        const there = `node_modules/${name}/package.json` in installed ? 'there' : 'absent';
        const terminal = output.trim().replaceAll('\n', ' / ') || 'nothing';
        console.log(`  ${who}: ${code}, ${there}; terminal: ${terminal}`);
        if (said.length > 0) console.log(`    host console: ${said.join(' / ')}`);
      }
    }
} finally {
  await beside.close();
  archives.server.close();
  noCors.server.close();
}
