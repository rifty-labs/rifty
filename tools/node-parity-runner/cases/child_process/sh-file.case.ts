import type { ParityCase } from '../../src/types.ts';

/**
 * A program starts a sh file by its path, by `sh <file>`, through `PATH` and from a `sh -c` line:
 * the whole sh language runs in it, its programs read the rest of its stdin, `exec` ends it.
 */
export default {
  setup: {
    files: {
      'project/bin/tool': `#!/bin/sh
# launcher
dir=$(dirname "$(echo "$0" | sed -e 's,\\\\\\\\,/,g')")
greet() { echo "$1 from $(basename "$dir")"; }
greet "\${1:-nobody}"
i=0
while [ $i -lt 2 ]; do i=$((i + 1)); echo "turn $i"; done
read -r first
echo "read $first"
node "$dir/../rest.js"
cat <<EOF >&2
args $#
EOF
exec node "$dir/../end.js" "$@"
echo never
`,
      'project/bin/strict': '#!/bin/sh -e\necho "$#"\nfalse\necho never\n',
      'project/rest.js': 'process.stdin.on("data", (d) => process.stdout.write("node " + d));\n',
      'project/end.js': 'console.log(process.argv.slice(2)); process.exitCode = 7;\n',
      'project/bad.sh': 'if true; then\necho a\n',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
if (!process.versions.rifty)
  for (const file of ['bin/tool', 'bin/strict']) require('node:fs').chmodSync(file, 0o755);
const PATH = [process.cwd() + '/bin', require('node:path').dirname(process.execPath), '/usr/bin', '/bin'].join(':');
const env = { ...process.env, PATH };
const run = (file, args, input) => new Promise((resolve) => {
  const child = cp.spawn(file, args, { env });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code, signal) => resolve(JSON.stringify({ code, signal, out, err })));
  child.stdin.end(input);
});
(async () => {
  console.log(await run('./bin/tool', ['a', 'b c'], 'one\\ntwo\\nthree\\n'));
  console.log(await run('tool', [], 'one\\ntwo\\n'));
  console.log(await run('sh', ['bin/tool', 'x'], 'l\\nm\\n'));
  console.log(await run('sh', ['-c', 'tool y; echo "status $?"'], 'l\\nm\\n'));
  console.log(await run('strict', ['1', '2']));
  console.log(await run('sh', ['strict', '1']));
  console.log(await run('sh', ['bin/strict', '1']));
  console.log(await run('sh', ['bad.sh']));
  console.log(await run('sh', ['missing.sh']));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 7,
} satisfies ParityCase;
