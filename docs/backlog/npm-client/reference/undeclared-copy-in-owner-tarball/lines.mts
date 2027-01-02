// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. The whole output of two installs of the form of probe.mts, nothing on top:
// npm 11.21.3 and rifty's `npm` (its shell command in Node: tests/integration/fixtures/npm-beside-rifty.ts, not a browser).
const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
const j = JSON.stringify;
const tar = (files: Record<string, string>) =>
  gzip(
    concat(
      ...Object.entries(files).flatMap(([p, t]) => {
        const b = new TextEncoder().encode(t);
        return [buildHeader(`package/${p}`, b.length), padToBlock(b)];
      }),
      TAR_TRAILER,
    ),
  );
const fields = { dependencies: { leaf: '^1.0.0' } };
const b = await npmBesideRifty(
  { leaf: { '1.0.0': {}, '1.1.0': {} }, owner: { '1.0.0': fields } },
  {
    'owner@1.0.0': await tar({
      'package.json': j({ name: 'owner', version: '1.0.0', ...fields }),
      'node_modules/leaf/package.json': j({ name: 'leaf', version: '1.0.0' }),
    }),
  },
);
try {
  for (const who of ['npm', 'coi', 'no-coi'] as const) {
    const p = who === 'npm' ? await b.npmProject() : await b.riftyProject(who);
    await p.write({
      'package.json': j({ name: 'app', version: '1.0.0', dependencies: { owner: '1.0.0' } }),
    });
    for (const n of [1, 2]) {
      const r = await p.run('npm install 2>&1');
      console.log(
        `${who} | install ${n} | exit ${r.code} | ${r.output.trim().replaceAll('\n', ' / ')}`,
      );
    }
  }
} finally {
  await b.close();
}
