// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set; about a minute. `leaf` is in the tarball of a package, its
// owner. Every combination below: install, the change, then five commands, npm 11.21.3 beside rifty (coi). A line per form:
// for each step how many paths of `node_modules` are unlike npm's, and how many of npm's are not there.
const R = process.cwd();
const { npmBesideRifty } = await import(`${R}/tests/integration/fixtures/npm-beside-rifty.ts`);
const { TAR_TRAILER, buildHeader, concat, gzip, padToBlock } = await import(
  `${R}/packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
type Files = Record<string, string>;
interface Outcome {
  code: number;
  own: Files;
  installed: Files;
}
interface Project {
  write(files: Files): Promise<void>;
  run(line: string): Promise<Outcome>;
}
const json = JSON.stringify;
const tarball = (files: Files): Promise<Uint8Array> =>
  gzip(
    concat(
      ...Object.entries(files).flatMap(([path, text]) => {
        const body = new TextEncoder().encode(text);
        return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
      }),
      TAR_TRAILER,
    ),
  );

const LINES = [
  'npm install',
  'npm install more',
  'npm uninstall more',
  'npm ci',
  'npm install',
] as const;
interface Form {
  says: 'leaf' | 'inner' | 'nothing';
  needs: 'dependency' | 'optional' | 'no';
  top: 'leaf@2' | 'none';
  manifest: 'whole' | 'torn';
  change: 'none' | 'edited';
  place: 'node_modules' | 'file: directory';
  also: string;
}
const published: Record<string, Record<string, object>> = {
  inner: { '1.0.0': {} },
  leaf: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
  more: { '1.0.0': {} },
};
const archives: Record<string, Uint8Array> = {
  'leaf@1.1.0': await tarball({
    'package.json': json({ name: 'leaf', version: '1.1.0' }),
    'index.js': '1.1.0',
    'only-1.1.0.js': '1',
  }),
};
const ownerOf = ({ says, needs, manifest }: Form) => `says-${says}-needs-${needs}-${manifest}`;
const forms: Form[] = [];
for (const says of ['leaf', 'inner', 'nothing'] as const)
  for (const needs of ['dependency', 'optional', 'no'] as const)
    for (const manifest of ['whole', 'torn'] as const) {
      const base = { says, needs, manifest, also: '' };
      for (const top of ['leaf@2', 'none'] as const)
        for (const change of ['none', 'edited'] as const)
          for (const place of ['node_modules', 'file: directory'] as const)
            forms.push({ ...base, top, change, place });
      if (manifest === 'whole')
        for (const change of ['none', 'edited'] as const)
          for (const also of [
            'the project bundles the owner',
            'leaf to another version',
            'the project bundles the owner, leaf to another version',
            'the owner anew',
            'the owner to another version',
          ])
            forms.push({ ...base, top: 'leaf@2', change, place: 'node_modules', also });
      const name = ownerOf({ ...base, top: 'none', change: 'none', place: 'node_modules' });
      const fields = {
        bin: { [name]: 'index.js' },
        dependencies: {
          ...(says === 'inner' && { inner: '1.0.0' }),
          ...(needs === 'dependency' && { leaf: '^1.0.0' }),
        },
        ...(needs === 'optional' && { optionalDependencies: { leaf: '^1.0.0' } }),
        ...(says !== 'nothing' && { bundleDependencies: [says] }),
      };
      published[name] = { '1.0.0': fields, '2.0.0': {} };
      archives[`${name}@1.0.0`] = await tarball({
        'package.json': json({ name, version: '1.0.0', ...fields }),
        'index.js': '1',
        ...(says === 'inner' && {
          'node_modules/inner/package.json': json({ name: 'inner', version: '1.0.0' }),
          'node_modules/inner/index.js': '1',
        }),
        'node_modules/leaf/package.json':
          manifest === 'torn' ? '{"name":' : json({ name: 'leaf', version: '1.0.0', in: name }),
        'node_modules/leaf/index.js': 'in the tarball',
      });
    }

const beside = await npmBesideRifty(published, archives);
const tree = ({ own, installed }: Outcome): Files =>
  Object.fromEntries(
    Object.entries({ ...own, ...installed }).filter(
      ([path]) =>
        path.includes('node_modules/') && !/\/\.bin\/|\.package-lock|install-stamp/.test(path),
    ),
  );
async function steps(project: Project, form: Form): Promise<Files[]> {
  const owner = ownerOf(form);
  const isLinked = form.place === 'file: directory';
  const updates = form.also.includes('leaf to another version');
  const app = (leaf: string, ownerVersion = '1.0.0') => ({
    'package.json': json({
      name: 'app',
      version: '1.0.0',
      dependencies: {
        ...(form.top === 'leaf@2' && { leaf: '2.0.0' }),
        ...(isLinked ? { lib: 'file:lib', [owner]: '2.0.0' } : { [owner]: ownerVersion }),
      },
      ...(form.also.includes('bundles') && { bundleDependencies: [owner] }),
      ...(updates && { overrides: { [owner]: { leaf } } }),
    }),
  });
  await project.write({
    ...app('1.1.0'),
    ...(isLinked && {
      'lib/package.json': json({
        name: 'lib',
        version: '1.0.0',
        dependencies: { [owner]: '1.0.0' },
      }),
    }),
  });
  const trees = [tree(await project.run('npm install'))];
  const at = `${isLinked ? 'lib/' : ''}node_modules/${owner}/node_modules/leaf/package.json`;
  if (form.change === 'edited')
    await project.write({ [at]: json({ name: 'leaf', version: '9.9.9' }) });
  if (updates) await project.write(app('1.0.0'));
  if (form.also === 'the owner anew') await project.run(`rm node_modules/.bin/${owner}`);
  if (form.also === 'the owner to another version') await project.write(app('1.1.0', '2.0.0'));
  for (const line of LINES) trees.push(tree(await project.run(line)));
  return trees;
}

const lines: string[] = [];
const count = { unlike: 0, missing: 0 };
const queue = forms.entries();
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (const [index, form] of queue) {
      const npm = await steps(await beside.npmProject(), form);
      const rifty = await steps(await beside.riftyProject('coi'), form);
      const unlike = npm.map((files, step) => {
        const paths = new Set([...Object.keys(files), ...Object.keys(rifty[step]!)]);
        return [...paths].filter((path) => files[path] !== rifty[step]![path]).length;
      });
      const missing = npm.map(
        (files, step) => Object.keys(files).filter((path) => !(path in rifty[step]!)).length,
      );
      if (unlike.some(Boolean)) count.unlike++;
      if (missing.some(Boolean)) count.missing++;
      const { says, needs, top, manifest, change, place, also } = form;
      lines[index] =
        `says ${says} | needs ${needs} | top ${top} | manifest ${manifest} | ${change} | ${place} | ${also || '-'} | unlike ${unlike.join(' ')} | missing ${missing.join(' ')}`;
    }
  }),
);
await beside.close();
console.log(`steps: npm install, the change, ${LINES.join(', ')}`);
console.log(lines.join('\n'));
console.log(
  `${forms.length} forms: ${count.unlike} unlike npm at some step, ${count.missing} miss a file npm has`,
);
