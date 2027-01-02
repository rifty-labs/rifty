// pnpm exec tsx <this> [repeats], from the root of a checkout, TMPDIR set. `leaf@1.0.0` is in the tarball of `owner`, which needs
// leaf ^1.0.0 and does not name it in bundleDependencies; the registry has leaf 1.0.0, 1.1.0, 2.0.0. What does require('leaf') from `owner`
// give? The tree each installer leaves is written to a directory and asked by real Node. npm 11.21.3 (N times) beside rifty's npm (its shell
// command in Node: tests/integration/fixtures/npm-beside-rifty.ts, not a browser; once per tier) and install() (the API, no script host).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const R = process.cwd();
const N = Number(process.argv[2] ?? 6);
if (!process.env.TMPDIR) throw new Error('TMPDIR');
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { RegistryClient, install } = await import(`${R}/packages/npm-client/src/index.ts`);
const { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } = await import(
  `${R}/packages/vfs/src/internal/index.ts`
);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
type F = Record<string, string>;
const j = JSON.stringify;
const tar = (files: F) =>
  gzip(
    concat(
      ...Object.entries(files).flatMap(([p, t]) => {
        const b = new TextEncoder().encode(t);
        return [buildHeader(`package/${p}`, b.length), padToBlock(b)];
      }),
      TAR_TRAILER,
    ),
  );
const many = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [`fill/${i}.js`, `// ${i} ${'x'.repeat(200)}`]),
  );
const fields = { dependencies: { leaf: '^1.0.0' } };
const leaf = (v: string, n = 0) => ({
  'package.json': j({ name: 'leaf', version: v }),
  ...many(n),
  'index.js': `module.exports = 'code ${v}, manifest ' + require('./package.json').version`,
});
const SIZES: [string, number, number][] = [
  ['both small', 0, 0],
  ['leaf of the registry 400 files', 400, 0],
  ['owner 400 files', 0, 400],
];
const ask = (files: F) => {
  const dir = mkdtempSync(join(process.env.TMPDIR!, 'd86-'));
  try {
    for (const [p, t] of Object.entries(files)) {
      if (t.startsWith('-> ')) continue;
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
    try {
      return execFileSync(process.execPath, ['-p', "require('owner')"], {
        cwd: dir,
        encoding: 'utf8',
      }).trim();
    } catch {
      return 'THROWS';
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
};
const tally = new Map<string, number>();
const note = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
await Promise.all(
  SIZES.map(async ([size, l, o]) => {
    const b = await npmBesideRifty(
      { leaf: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} }, owner: { '1.0.0': fields } },
      {
        'leaf@1.0.0': await tar(leaf('1.0.0')),
        'leaf@1.1.0': await tar(leaf('1.1.0', l)),
        'leaf@2.0.0': await tar(leaf('2.0.0')),
        'owner@1.0.0': await tar({
          'package.json': j({ name: 'owner', version: '1.0.0', ...fields }),
          'index.js': "module.exports = require('leaf')",
          ...many(o),
          ...Object.fromEntries(
            Object.entries(leaf('1.0.0')).map(([p, t]) => [`node_modules/leaf/${p}`, t]),
          ),
        }),
      },
    );
    for (const top of ['leaf@2 on top', 'nothing on top']) {
      const app = {
        'package.json': j({
          name: 'app',
          version: '1.0.0',
          dependencies: { owner: '1.0.0', ...(top.startsWith('leaf') && { leaf: '2.0.0' }) },
        }),
      };
      for (const who of ['npm', 'coi', 'no-coi'] as const)
        for (let i = 0; i < (who === 'npm' ? N : 1); i++) {
          const p = who === 'npm' ? await b.npmProject() : await b.riftyProject(who);
          await p.write(app);
          for (const step of ['1 npm install', '2 npm install', '3 npm ci']) {
            const r = await p.run(step.slice(2));
            const e = JSON.parse(r.own['package-lock.json']).packages;
            const at = e['node_modules/owner/node_modules/leaf'] ?? e['node_modules/leaf'];
            note(
              [
                size,
                top,
                step,
                who,
                `require gives: ${ask({ ...r.own, ...r.installed })}`,
                `lock ${at?.version}${at?.inBundle ? ' inBundle' : ''}`,
                `exit ${r.code}`,
                /leaf|owner.*(warn|differ)/i.test(r.output.replace(/^npm: \+ .*$/gm, ''))
                  ? `says: ${r.output.trim().slice(0, 200)}`
                  : 'no word of leaf',
              ].join(' | '),
            );
          }
        }
      {
        const m = createMemoryFs();
        const vfs = new LinkResolvingVfs(m.vfs, new LinkResolvingFsSync(m.fsSync));
        await vfs.mkdir('/project', { recursive: true });
        await vfs.writeFile('/project/package.json', app['package.json']);
        for (const step of ['1 install()', '2 install()']) {
          await install({
            vfs,
            cwd: '/project',
            registry: new RegistryClient({ baseUrl: b.origin, maxRetries: 0 }),
          });
          const files: F = {};
          const walk = async (at: string): Promise<void> => {
            for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(
              `/project/${at}`,
            )) {
              if (isSymbolicLink) continue;
              if (isDirectory) await walk(`${at}${name}/`);
              else files[`${at}${name}`] = await vfs.readFileText(`/project/${at}${name}`);
            }
          };
          await walk('');
          const e = JSON.parse(files['package-lock.json']!).packages;
          const at = e['node_modules/owner/node_modules/leaf'] ?? e['node_modules/leaf'];
          note(
            [
              size,
              top,
              step,
              'install() with no script host',
              `require gives: ${ask(files)}`,
              `lock ${at?.version}${at?.inBundle ? ' inBundle' : ''}`,
              'resolves',
            ].join(' | '),
          );
        }
      }
    }
    await b.close();
  }),
);
console.log(
  [...tally]
    .sort(([a], [c]) => (a < c ? -1 : 1))
    .map(([k, n]) => `${k} | ${n}x`)
    .join('\n'),
);
