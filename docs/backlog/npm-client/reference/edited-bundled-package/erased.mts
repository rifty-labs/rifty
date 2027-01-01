// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set. `inner` is bundled in `holder`, which does not change. First:
// `inner` changed by hand on disk, and nothing changed but its `package.json` torn in the tarball; each of three commands in turn
// the first after that. Then: changed by an install script, nothing by hand, and `npm install`. npm 11.21.3 beside rifty; what is
// left of `inner` after each command, and whether the first one's output names `inner` outside the lines of `npm warn`.
const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
type Files = Record<string, string>;
const json = JSON.stringify;
const HOLDER = 'node_modules/holder';
const AT = `${HOLDER}/node_modules/inner`;
const needs = { dependencies: { inner: '1.0.0' }, bundleDependencies: ['inner'] };

async function open(holder: object, inner: object, neighbour: object, torn?: string) {
  const files = {
    'package.json': json({ name: 'holder', version: '1.0.0', ...needs, ...holder }),
    'index.js': '1',
    'node_modules/inner/package.json': torn ?? json({ name: 'inner', version: '1.0.0', ...inner }),
    'node_modules/inner/index.js': '1',
  };
  const parts = Object.entries(files).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
  });
  return await npmBesideRifty(
    {
      inner: { '1.0.0': {} },
      more: { '1.0.0': {} },
      holder: { '1.0.0': { ...needs, ...holder } },
      neighbour: { '1.0.0': neighbour },
    },
    { 'holder@1.0.0': await gzip(concat(...parts, TAR_TRAILER)) },
  );
}
const left = ({ code, installed }: { code: number; installed: Files }) => {
  const files = Object.keys(installed).filter((path) => `${path}/`.startsWith(`${AT}/`));
  const shown = files.map((path) => (path === AT ? 'a file' : path.slice(AT.length + 1)));
  return `exit ${code}, ${shown.join(' + ') || 'NOTHING'}`;
};
type Beside = Awaited<ReturnType<typeof open>>;
const lines: string[] = [];
const FIRST = ['npm install', 'npm install more', 'npm uninstall neighbour'];
async function show(
  beside: Beside,
  label: string,
  damage: Files,
  gone: string[],
  first = 'npm install',
) {
  for (const who of ['npm', 'coi', 'no-coi']) {
    const project = who === 'npm' ? await beside.npmProject() : await beside.riftyProject(who);
    await project.write({
      'package.json': json({
        name: 'app',
        version: '1.0.0',
        dependencies: { holder: '1.0.0', neighbour: '1.0.0' },
      }),
    });
    const cells = [`npm install: ${left(await project.run('npm install'))}`];
    for (const path of gone) await project.run(`rm -r ${path}`);
    await project.write(damage);
    let said = '';
    for (const line of [first, 'npm install', 'npm ci']) {
      const outcome = await project.run(line);
      if (cells.length === 1)
        said = /\binner\b/.test(outcome.output.replace(/^npm warn.*$/gm, ''))
          ? 'named'
          : 'not named';
      cells.push(`${line}: ${left(outcome)}`);
    }
    lines.push(`${label} | ${who} | ${cells.join(' ; ')} | ${said}`);
  }
}

const byHand = await open({}, {}, {});
const manifest = `${AT}/package.json`;
const HAND: [string, Files, string[]][] = [
  ['another version', { [manifest]: json({ name: 'inner', version: '9.9.9' }) }, []],
  ['another name', { [manifest]: json({ name: 'other', version: '1.0.0' }) }, []],
  ['torn package.json', { [manifest]: '{"name":' }, []],
  ['package.json gone', {}, [manifest]],
  ['a file in its place', { [AT]: 'mine' }, [AT]],
  ['the directory gone', {}, [AT]],
  ['a field more', { [manifest]: json({ name: 'inner', version: '1.0.0', more: 1 }) }, []],
  ['code edited', { [`${AT}/index.js`]: 'edited' }, []],
];
await Promise.all(
  FIRST.map(async (first) => {
    for (const [what, files, gone] of HAND)
      await show(byHand, `by hand | ${what}`, files, gone, first);
  }),
);
await byHand.close();

const tornThere = await open({}, {}, {}, '{"name":');
await Promise.all(
  FIRST.map((first) => show(tornThere, 'nothing changed | torn in the tarball', {}, [], first)),
);
await tornThere.close();

for (const [what, text] of [
  ['another version', json({ name: 'inner', version: '1.0.1' })],
  ['a field more', json({ name: 'inner', version: '1.0.0', more: 1 })],
]) {
  const writes = (path: string) => ({
    scripts: { postinstall: `echo '${text}' > ${path}package.json` },
  });
  const whose: [string, object, object, object][] = [
    ['the package around it', writes('node_modules/inner/'), {}, {}],
    ['the bundled package', {}, writes(''), {}],
    ['a neighbour', {}, {}, writes('../holder/node_modules/inner/')],
  ];
  for (const [who, ...packages] of whose) {
    const beside = await open(...(packages as [object, object, object]));
    await show(beside, `by a postinstall of ${who} | ${what}`, {}, []);
    await beside.close();
  }
}
console.log(lines.sort().join('\n'));
