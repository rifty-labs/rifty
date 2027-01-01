/**
 * A `#!` naming a `…/node` the machine does not have, run by its path from a child on a Worker: the
 * route that ships on main. The same row a same-realm child gives (`same-realm-shebang`).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  cwd: '/project',
  setup: {
    files: {
      'project/sb-missing':
        "#!/no/such/dir/node\nconsole.log('ran', process.argv.slice(2).join(','));\n",
    },
  },
  // Declared (Node's side): any absolute `…/node` runs with node, present or not (compat shell.md
  // «Running a file»; backlog shell/shebang-node-interpreter-not-checked).
  nodeDeclared: (stdout) =>
    stdout.replace('execFile ./sb-missing -> ENOENT ""', 'execFile ./sb-missing -> 0 "ran a\\n"'),
  code: `
    const cp = require('node:child_process');
    require('node:fs').chmodSync('sb-missing', 0o755);
    cp.execFile('./sb-missing', ['a'], (e, out) => console.log('execFile ./sb-missing ->', e ? e.code : 0, JSON.stringify(out)));
  `,
};

export default c;
