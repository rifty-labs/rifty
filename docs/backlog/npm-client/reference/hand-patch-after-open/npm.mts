// pnpm exec tsx <this>, from the root of a checkout, TMPDIR set: the edits of `probe.spec.ts` under npm 11.21.3.
const { npmBesideRifty } = await import(
  `${process.cwd()}/tests/integration/fixtures/npm-beside-rifty.ts`
);
const beside = await npmBesideRifty({ plain: { '1.0.0': {} } });
const manifest = { name: 'plain', version: '1.0.0', userField: 'user edit' };
const edits = {
  'a line in its code': ['node_modules/plain/index.js', '// user edit'],
  'a field in its package.json': ['node_modules/plain/package.json', JSON.stringify(manifest)],
} as const;
try {
  for (const [edit, [path, text]] of Object.entries(edits)) {
    const project = await beside.npmProject();
    await project.write({
      'package.json': '{"name":"app","version":"1.0.0","dependencies":{"plain":"1.0.0"}}',
    });
    const { record } = await project.run('npm install');
    await project.write({ [path]: text });
    const { code, installed } = await project.run('npm install');
    console.log(`## ${edit}`);
    console.log(
      `npm install: .package-lock.json ${record ? 'there' : 'absent'}; edited, npm install: exit ${code}, the edit ${installed[path]?.includes('user edit') ? 'there' : 'absent'}`,
    );
  }
} finally {
  await beside.close();
}
