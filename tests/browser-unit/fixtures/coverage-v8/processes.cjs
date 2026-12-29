// What each process and thread leaves in `NODE_V8_COVERAGE`. Node's own modules, which c8 drops, are not in rifty's.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');

function written(name) {
  const {
    result,
    timestamp,
    'source-map-cache': maps,
    ...rest
  } = JSON.parse(fs.readFileSync(`cov/${name}`, 'utf8'));
  const last = (url) => url.split('/').pop();
  const functions = (all) =>
    all.map(({ functionName, isBlockCoverage, ranges }) => {
      const counts = ranges.map((range) =>
        [range.startOffset, range.endOffset, range.count].join('-'),
      );
      return `${functionName}:${isBlockCoverage}:${counts.join('+')}`;
    });
  return [
    /-(\d+)\.json$/.exec(name)[1],
    typeof timestamp,
    ...Object.keys(rest),
    ...result
      .filter(({ url }) => !url.startsWith('node:'))
      .map((script) => `${last(script.url)} ${functions(script.functions).join(' ')}`),
    ...Object.entries(maps ?? {}).map(
      ([url, map]) => last(url) + JSON.stringify(map).replace(/file:[^"]*\//g, ''),
    ),
  ].join(' | ');
}
function run(label, args, env = { NODE_V8_COVERAGE: 'cov' }) {
  const { PATH } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    env: { PATH, ...env },
    encoding: 'utf8',
  });
  const said = stderr.split('\n').find((line) => /Error|Failed/.test(line)) ?? '';
  console.log(
    '==',
    label,
    status,
    JSON.stringify(stdout),
    said.replace(/file .*\/cov\/coverage-\d+-\d+-/, 'file '),
  );
  const files =
    fs.existsSync('cov') && fs.statSync('cov').isDirectory() ? fs.readdirSync('cov') : [];
  for (const line of files.map(written).sort()) console.log(' ', label, line);
  fs.rmSync('cov', { recursive: true, force: true });
}

fs.writeFileSync(
  'mapped.cjs',
  'function t() { return 1; }\nt();\n//# sourceMappingURL=mapped.map\n',
);
fs.writeFileSync('mapped.map', '{"version":3,"sources":["t.ts"],"names":[],"mappings":"AAAA"}');
fs.writeFileSync('own.mjs', 'export const h = (x) => x && 2;\nh(1);\n');
fs.writeFileSync('cov.env', 'NODE_V8_COVERAGE=cov\n');
for (const mode of [
  'none',
  'child',
  'child off',
  'thread',
  'thread without',
  'exit',
  'throw',
  'reject',
  'reallyExit',
  'take',
  'signal',
  'abort',
  'replaced',
  'delete',
  'on exit',
])
  run(mode, ['covered.cjs', mode]);
run('module', ['own.mjs']);
run('source map', ['mapped.cjs']);
fs.writeFileSync(
  'gone.cjs',
  "require('./mapped.cjs');\nrequire('node:fs').unlinkSync('mapped.map');\n",
);
run('source map gone', ['gone.cjs']);
run('preload', ['-r', './pick.cjs', 'own.mjs']);
run('empty', ['own.mjs'], { NODE_V8_COVERAGE: '' });
run('from a file', ['--env-file=cov.env', 'own.mjs'], {});
fs.writeFileSync('cov', '');
run('a file in the way', ['own.mjs']);
