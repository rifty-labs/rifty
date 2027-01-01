// npm/cli scripts/smoke-tests.sh, Yarn scripts/e2e-setup-ci.sh and Next.js
// scripts/check-examples.sh + scripts/benchmark-boot-time.sh.
const build = `set -e
RUNNER_TEMP=$(mktemp -d)
TEMP_DIR="$(mktemp -d)"
tmp=$(mktemp)
test -d "$RUNNER_TEMP" && test -d "$TEMP_DIR" && test -f "$tmp" && test "$RUNNER_TEMP" != "$TEMP_DIR" || exit 1
RESULT=123,456
LISTEN=$(echo "$RESULT" | cut -d',' -f1)
READY=$(echo "$RESULT" | cut -d',' -f2)
echo "$LISTEN $READY" | tr ' ' '\\n' > "$tmp"
ln -s "$tmp" "$TEMP_DIR/link"
cat "$TEMP_DIR/link"
touch "$RUNNER_TEMP/x"
test -f "$RUNNER_TEMP/x"
rm -rf "$RUNNER_TEMP" "$TEMP_DIR" "$tmp"
echo build-ok`;

const children = `const { execFile } = require('node:child_process')
const run = (cmd, args, input='') => new Promise((resolve, reject) => {
  const child = execFile(cmd, args, (error, out, err) => error || err ? reject(error || err) : resolve(out.trim()))
  child.stdin.end(input)
})
;(async () => {
  const fs = require('node:fs')
  const dir = await run('mktemp', ['-d'])
  if (!fs.statSync(dir).isDirectory()) throw Error(dir)
  await run('ln', ['-s', 'missing', dir + '/link'])
  if (fs.readlinkSync(dir + '/link') !== 'missing') throw Error('link')
  if (+await run('nproc', []) !== require('node:os').availableParallelism()) throw Error('cpu count')
  if (await run('date', ['-u', '+%Z']) !== 'UTC') throw Error('zone')
  console.log('children', await run('tr', ['A-Z', 'a-z'], 'JS'), await run('cut', ['-d/', '-f2'], 'org/repo'))
})().catch(e => { console.error(e); process.exitCode = 1 })`;

export const files = {
  'package.json': JSON.stringify({ name: 'sample', scripts: { build: 'sh build.sh' } }),
  'build.sh': build,
  'children.cjs': children,
};
export const cases = [
  ['which mktemp tr cut date ln nproc', 'mktemp\ntr\ncut\ndate\nln\nnproc\n'],
  ["sh -c 'env date -u +%Z' && echo +%Z | xargs date -u", 'UTC\nUTC\n'],
  ['npm run build', '123\n456\nbuild-ok\n'],
  ['node children.cjs', 'children js repo\n'],
] as const;
