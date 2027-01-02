// pnpm exec tsx <this> [repeats], from the root of a checkout, TMPDIR set. rifty's `npm: + <name>@<version>` lines of
// `npm install`: (1) printed for a package that the failed install did not install; (2) their order from run to run;
// (3) the refusal of a tarball of an alias whose key is for another path. npm 11.21.3 beside rifty's `npm` (its shell
// command in Node: tests/integration/fixtures/npm-beside-rifty.ts, not a browser). stdout and stderr together.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const R = process.cwd();
const N = Number(process.argv[2] ?? 15);
const { npmBesideRifty, tarballOf } = await import(
  `${R}/tests/integration/fixtures/npm-beside-rifty.ts`
);
const { computeIntegrity } = await import(`${R}/packages/npm-client/src/tarball-cache.ts`);

const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
const MANY = Array.from({ length: 16 }, (_, i) => `a${i + 1}`); // more than the 8 fetched at once
/** The even ones have 2000 files more. */
const sized = (name: string) => {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name, version: '1.0.0' }),
    'index.js': '',
  };
  if (Number(name.slice(1)) % 2 === 0)
    for (let i = 0; i < 2000; i++) files[`fill/${i}.js`] = `// ${i} ${'x'.repeat(200)}`;
  return gzip(
    concat(
      ...Object.entries(files).flatMap(([p, t]) => {
        const b = new TextEncoder().encode(t);
        return [buildHeader(`package/${p}`, b.length), padToBlock(b)];
      }),
      TAR_TRAILER,
    ),
  );
};
const beside = await npmBesideRifty(
  {
    plain: { '1.0.0': {} },
    gone: { '1.0.0': {} },
    ...Object.fromEntries(MANY.map((n) => [n, { '1.0.0': {} }])),
  },
  {
    'gone@1.0.0': null,
    ...Object.fromEntries(await Promise.all(MANY.map(async (n) => [`${n}@1.0.0`, await sized(n)]))),
  },
);

// A registry that wants a key for all; its tarballs are also served under `/old/`, which the key of `/npm/` does not cover.
const TOKEN = 'npm_S3cret';
const manifest = { name: '@acme/secret', version: '1.0.0' };
const archive = await tarballOf(manifest);
const integrity = await computeIntegrity(archive);
const own = createServer((asked, answer) => {
  if (asked.headers.authorization !== `Bearer ${TOKEN}`)
    return answer.writeHead(401).end('{"error":"no key"}');
  const path = decodeURIComponent(asked.url!);
  if (/^\/(?:npm|old)\/@acme\/secret\/-\/secret-1\.0\.0\.tgz$/.test(path))
    return answer.end(archive);
  answer.writeHead(404).end('{}');
});
await new Promise<void>((done) => own.listen(0, '127.0.0.1', done));
const at = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;

const short = (text: string) =>
  text
    .replaceAll(at, '<own>')
    .replaceAll(beside.origin, '<registry>')
    .replace(/\n+$/, '')
    .replaceAll('\n', ' / ');
const runners = [
  ['npm', beside.npm],
  ['rifty coi', beside.riftyOn('coi')],
  ['rifty no-coi', beside.riftyOn('no-coi')],
] as const;

try {
  // (1) A tarball that is gone, beside one that comes.
  const failing = {
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: { plain: '1.0.0', gone: '1.0.0' },
    }),
  };
  for (const [who, run] of runners) {
    const r = await run(failing, 'npm install 2>&1');
    const installed = Object.keys(r.installed).filter((p) => p.endsWith('/package.json'));
    console.log(
      [
        '1 plain + gone (tarball 404)',
        who,
        `exit ${r.code}`,
        `installed: ${installed.join(' ') || 'nothing'}`,
        `output: ${short(r.output).slice(0, 400)}`,
      ].join(' | '),
    );
  }
  // (3) An alias of a scoped package, a lock with its tarball under `/old/`, the key of `/npm/` alone.
  const alias = { foo: 'npm:@acme/secret@1.0.0' };
  const lock = {
    name: 'app',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'app', version: '1.0.0', dependencies: alias },
      'node_modules/foo': {
        name: '@acme/secret',
        version: '1.0.0',
        resolved: `${at}/old/@acme/secret/-/secret-1.0.0.tgz`,
        integrity,
      },
    },
  };
  const aliased = {
    '.npmrc': `@acme:registry=${at}/npm/\n${at.replace('http:', '')}/npm/:_authToken=${TOKEN}\n`,
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0', dependencies: alias }),
    'package-lock.json': JSON.stringify(lock),
  };
  for (const [who, run] of runners) {
    const r = await run(aliased, 'npm ci 2>&1');
    console.log(
      [
        '3 alias, tarball under /old/, key of /npm/',
        who,
        `exit ${r.code}`,
        `output: ${short(r.output)
          .replace(/\/\S+-debug-0\.log/g, '<log>')
          .slice(0, 500)}`,
      ].join(' | '),
    );
  }
  // After the alias: npm's cache (one for all its runs) would have the tarball.
  const direct = JSON.parse(JSON.stringify(lock));
  direct.packages[''].dependencies = { '@acme/secret': '1.0.0' };
  const { 'node_modules/foo': aliasedEntry, ...others } = direct.packages;
  direct.packages = {
    ...others,
    'node_modules/@acme/secret': { version: '1.0.0', resolved: aliasedEntry.resolved, integrity },
  };
  const unaliased = {
    ...aliased,
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: { '@acme/secret': '1.0.0' },
    }),
    'package-lock.json': JSON.stringify(direct),
  };
  for (const [who, run] of runners) {
    const r = await run(unaliased, 'npm ci 2>&1');
    console.log(
      [
        '3 control: no alias, tarball under /old/, key of /npm/',
        who,
        `exit ${r.code}`,
        `output: ${short(r.output)
          .replace(/\/\S+-debug-0\.log/g, '<log>')
          .slice(0, 500)}`,
      ].join(' | '),
    );
  }
  // (2) The order of the `+` lines of one project, N installs from nothing per tier.
  const many = {
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: Object.fromEntries(MANY.map((n) => [n, '1.0.0'])),
    }),
  };
  for (const [who, run] of runners.slice(1)) {
    const orders = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      const r = await run(many, 'npm install 2>&1');
      const order = [...r.output.matchAll(/^npm: \+ (\S+)@/gm)].map((m) => m[1]).join(' ');
      orders.set(`exit ${r.code}: ${order}`, (orders.get(`exit ${r.code}: ${order}`) ?? 0) + 1);
    }
    for (const [order, n] of orders)
      console.log(
        ['2 sixteen packages, order of the + lines', who, `${n} of ${N}`, order].join(' | '),
      );
  }
} finally {
  await beside.close();
  own.closeAllConnections();
  await new Promise((done) => own.close(done));
}
