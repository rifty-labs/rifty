// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. An optional package needs `@acme/closed`, which rifty
// cannot get: what npm 11.21.3 and rifty's `npm` (its shell command, in Node: tests/integration/fixtures/npm-beside-rifty.ts,
// not a browser) leave and say. stderr only, as `2>&1 >/dev/null`; `host` = console.warn of the process.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const R = process.cwd();
const { npmBesideRifty, tarballOf } = await import(
  `${R}/tests/integration/fixtures/npm-beside-rifty.ts`
);
const { computeIntegrity } = await import(`${R}/packages/npm-client/src/tarball-cache.ts`);

const needsKey: Record<string, number> = {};
const beside = await npmBesideRifty(
  {
    plain: { '1.0.0': {} },
    '@acme/closed': { '1.0.0': {} },
    '@priv/secret': { '1.0.0': {} },
    'reg-opt': { '1.0.0': { dependencies: { '@acme/closed': '1.0.0' } } },
  },
  {},
  needsKey,
);

// A registry of its own for the scope that lets npm (Node: no CORS) in and cuts off any other asker, as a browser
// makes a fetch to a registry without CORS headers fail (what packages/workbench/src/glue/npm-registry-mirror.test-fixture.ts does).
const manifest = { name: '@acme/closed', version: '1.0.0' };
const archive = await tarballOf(manifest);
const integrity = await computeIntegrity(archive);
const noCors = createServer((asked, answer) => {
  if (!String(asked.headers['user-agent']).startsWith('npm/')) return asked.socket.destroy();
  const self = `http://${asked.headers.host}`;
  if (asked.url === '/@acme%2fclosed' || asked.url === '/@acme/closed') {
    const version = {
      ...manifest,
      dist: { tarball: `${self}/@acme/closed/-/closed-1.0.0.tgz`, integrity },
    };
    return answer.end(
      JSON.stringify({
        name: manifest.name,
        'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': version },
      }),
    );
  }
  if (asked.url === '/@acme/closed/-/closed-1.0.0.tgz') return answer.end(archive);
  answer.writeHead(404).end('{}');
});
await new Promise<void>((done) => noCors.listen(0, '127.0.0.1', done));
const noCorsOrigin = `http://127.0.0.1:${(noCors.address() as AddressInfo).port}`;

const key = ['//registry.npmjs.org/', `${beside.origin.replace('http:', '')}/`]
  .map((at) => `${at}:_authToken=npm_S3cret\n`)
  .join('');
/** What makes `@acme/closed` out of reach, and the `.npmrc` of the project. */
const FORMS: [string, number | undefined, string][] = [
  ['the registry answers 404 without a key; key in .npmrc (not sent: proxy)', 404, key],
  ['the registry answers 401 without a key; key in .npmrc (not sent: proxy)', 401, key],
  ['the scope has a registry without CORS', undefined, `@acme:registry=${noCorsOrigin}/\n`],
  ['control: 404 to all, no key', 404, ''],
];
const local = JSON.stringify({
  name: 'local',
  version: '1.0.0',
  dependencies: { '@acme/closed': '1.0.0' },
});
/** Where the package that needs it is, and the command that names that package. */
const SHAPES: [string, Record<string, string>, object, string][] = [
  [
    'optional file:./local -> @acme/closed',
    { 'local/package.json': local },
    { local: 'file:./local' },
    'npm install ./local',
  ],
  [
    'optional reg-opt (registry) -> @acme/closed',
    {},
    { 'reg-opt': '1.0.0' },
    'npm install reg-opt',
  ],
  ['optional @acme/closed itself', {}, { '@acme/closed': '1.0.0' }, 'npm install @acme/closed'],
];
const host: string[] = [];
console.warn = (...args: unknown[]) => void host.push(args.join(' '));
const short = (text: string) =>
  text
    .trim()
    .replaceAll(/127\.0\.0\.1:\d+/g, '<port>')
    .replaceAll('\n', ' / ') || 'nothing';

try {
  for (const [form, status, npmrc] of FORMS) {
    for (const path of Object.keys(needsKey)) delete needsKey[path];
    if (status) needsKey['@acme/closed'] = status;
    for (const [shape, more, optional, named] of SHAPES)
      for (const line of ['npm install', named])
        for (const [who, run] of [
          ['npm', beside.npm],
          ['rifty coi', beside.riftyOn('coi')],
          ['rifty no-coi', beside.riftyOn('no-coi')],
        ] as const) {
          const files = {
            'package.json': JSON.stringify({
              name: 'app',
              version: '1.0.0',
              dependencies: { plain: '1.0.0' },
              optionalDependencies: optional,
            }),
            '.npmrc': npmrc,
            ...more,
          };
          host.length = 0;
          const r = await run(files, `${line} 2>&1 >/dev/null`);
          const has = (name: string) =>
            Object.keys(r.installed).some(
              (p) => p === `node_modules/${name}` || p.startsWith(`node_modules/${name}/`),
            );
          const saved = JSON.parse(r.own['package.json'] ?? '{}').optionalDependencies ?? {};
          console.log(
            [
              form,
              shape,
              line,
              who,
              `exit ${r.code}`,
              `local ${has('local') ? 'there' : 'absent'}`,
              `reg-opt ${has('reg-opt') ? 'there' : 'absent'}`,
              `@acme/closed ${has('@acme/closed') ? 'there' : 'absent'}`,
              `lock ${'package-lock.json' in r.own ? 'written' : 'none'}`,
              `optionalDependencies ${JSON.stringify(saved)}`,
              `stderr: ${short(r.output).slice(0, 300)}`,
              `host: ${short(host.join('\n')).slice(0, 200)}`,
            ].join(' | '),
          );
        }
  }
  // Beside them, in the same install: a required one, and an optional one the proxy refuses for a key that was not sent.
  for (const path of Object.keys(needsKey)) delete needsKey[path];
  needsKey['@priv/secret'] = 404;
  const npmrc = `@acme:registry=${noCorsOrigin}/\n${key}`;
  const BESIDE: [string, object, Record<string, string>][] = [
    [
      'required @acme/closed (no CORS)',
      { dependencies: { plain: '1.0.0', '@acme/closed': '1.0.0' } },
      {},
    ],
    [
      'optional file:./local -> @acme/closed (no CORS) + optional @priv/secret (404, key not sent)',
      {
        dependencies: { plain: '1.0.0' },
        optionalDependencies: { local: 'file:./local', '@priv/secret': '1.0.0' },
      },
      { 'local/package.json': local },
    ],
  ];
  for (const [shape, sections, more] of BESIDE)
    for (const [who, run] of [
      ['npm', beside.npm],
      ['rifty coi', beside.riftyOn('coi')],
      ['rifty no-coi', beside.riftyOn('no-coi')],
    ] as const) {
      host.length = 0;
      const r = await run(
        {
          'package.json': JSON.stringify({ name: 'app', version: '1.0.0', ...sections }),
          '.npmrc': npmrc,
          ...more,
        },
        'npm install 2>&1 >/dev/null',
      );
      const has = (name: string) =>
        Object.keys(r.installed).some(
          (p) => p === `node_modules/${name}` || p.startsWith(`node_modules/${name}/`),
        );
      console.log(
        [
          'beside',
          shape,
          'npm install',
          who,
          `exit ${r.code}`,
          `local ${has('local') ? 'there' : 'absent'}`,
          `@acme/closed ${has('@acme/closed') ? 'there' : 'absent'}`,
          `@priv/secret ${has('@priv/secret') ? 'there' : 'absent'}`,
          `stderr: ${short(r.output).slice(0, 400)}`,
          `host: ${short(host.join('\n')).slice(0, 200)}`,
        ].join(' | '),
      );
    }
} finally {
  await beside.close();
  noCors.closeAllConnections();
  await new Promise((done) => noCors.close(done));
}
