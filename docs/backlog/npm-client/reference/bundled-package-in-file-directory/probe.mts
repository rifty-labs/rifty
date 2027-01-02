// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. `lib` is a `file:` directory with holder@1.0.0 in its own
// `node_modules`, `inner` bundled in that. Damage to `inner` x state of the record, then `npm install`: npm 11.21.3
// beside rifty. Prints what is left of `inner`, after the next install too where that differs, and after `npm ci`.
const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
type Files = Record<string, string>;
const json = JSON.stringify;
const needs = { dependencies: { inner: '1.0.0' }, bundleDependencies: ['inner'] };
const INNER = ['package.json', 'index.js', 'lib.js'];
const parts = Object.entries({
  'package.json': json({ name: 'holder', version: '1.0.0', ...needs }),
  'index.js': '1',
  'node_modules/inner/package.json': json({ name: 'inner', version: '1.0.0' }),
  'node_modules/inner/index.js': '1',
  'node_modules/inner/lib.js': '1',
}).flatMap(([path, text]) => {
  const body = new TextEncoder().encode(text);
  return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
});
const beside = await npmBesideRifty(
  { inner: { '1.0.0': {} }, more: { '1.0.0': {} }, holder: { '1.0.0': needs, '2.0.0': {} } },
  { 'holder@1.0.0': await gzip(concat(...parts, TAR_TRAILER)) },
);

const HOLDER = 'lib/node_modules/holder';
const AT = `${HOLDER}/node_modules/inner`;
const edited = { [`${AT}/package.json`]: json({ name: 'inner', version: '9.9.9' }) };
const TORN = '{"name":';
const DAMAGE: [string, Files, string[]][] = [
  ['none', {}, []],
  ['a file of holder gone', {}, [`${HOLDER}/index.js`]],
  ["inner's package.json gone", {}, [`${AT}/package.json`]],
  ["inner's package.json edited", edited, []],
  ["inner's package.json torn", { [`${AT}/package.json`]: TORN }, []],
  ['edited, a file of holder gone', edited, [`${HOLDER}/index.js`]],
  ['edited, a file of inner gone', edited, [`${AT}/index.js`]],
];
const open = (who: string) => (who === 'npm' ? beside.npmProject() : beside.riftyProject(who));
const left = ({ own, installed }: { own: Files; installed: Files }) => {
  const all = { ...own, ...installed };
  const files = INNER.filter((file) => `${AT}/${file}` in all).map((file) => {
    const text = all[`${AT}/${file}`]!;
    return text.includes('9.9.9') ? `${file} (edited)` : text === TORN ? `${file} (torn)` : file;
  });
  return files.join(', ') || 'nothing';
};

for (const record of ['trusted', 'reopened', 'deleted', 'copied in'])
  for (const [damage, files, gone] of DAMAGE) {
    const cells: string[] = [];
    for (const who of record === 'reopened' ? ['coi', 'no-coi'] : ['npm', 'coi', 'no-coi']) {
      let project = await open(who);
      await project.write({
        'package.json': json({
          name: 'app',
          version: '1.0.0',
          dependencies: { lib: 'file:lib', holder: '2.0.0' },
        }),
        'lib/package.json': json({
          name: 'lib',
          version: '1.0.0',
          dependencies: { holder: '1.0.0' },
        }),
      });
      const first = await project.run('npm install');
      if (record === 'copied in') {
        project = await open(who);
        // The link to `lib` is made by an install of an empty one: the fixture makes none.
        const empty = json({ name: 'lib', version: '1.0.0' });
        const only = { name: 'app', version: '1.0.0', dependencies: { lib: 'file:lib' } };
        await project.write({ 'package.json': json(only), 'lib/package.json': empty });
        await project.run('npm install');
        for (const [path, text] of Object.entries<string>({ ...first.own, ...first.installed }))
          if (!text.startsWith('-> ')) await project.write({ [path]: text });
        await project.write({ 'node_modules/.package-lock.json': json(first.record, null, 2) });
        // No stamp of rifty's comes with a copied tree, and the session is another one.
        await project.run('rm -f node_modules/.rifty-install-stamp.json');
        if (who !== 'npm') await project.reopen();
      }
      await project.write(files);
      for (const path of gone) await project.run(`rm ${path}`);
      if (record === 'reopened') await project.reopen();
      if (record === 'deleted') await project.run('rm node_modules/.package-lock.json');
      const outcome = await project.run('npm install');
      const again = left(await project.run('npm install more'));
      const now = left(outcome);
      const clean = left(await project.run('npm ci'));
      const named = /inner/.test(outcome.output) ? ', inner named' : '';
      cells.push(
        `${who}: exit ${outcome.code}${named}, ${now}${again === now ? '' : `; then ${again}`}; npm ci: ${clean === INNER.join(', ') ? 'all three' : clean}`,
      );
    }
    console.log(`${record} | ${damage} | ${cells.join(' | ')}`);
  }
await beside.close();
