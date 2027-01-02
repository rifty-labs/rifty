/**
 * A `#!` naming a `…/node` the machine does not have, and a `#!` file without the execute bit, run by
 * their path from a child on a Worker: the route that ships on main. The same rows a same-realm child
 * gives (`same-realm-shebang`).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  cwd: '/project',
  setup: {
    files: {
      'project/sb-missing':
        "#!/no/such/dir/node\nconsole.log('ran', process.argv.slice(2).join(','));\n",
      'project/sb-noexec':
        "#!/usr/bin/env node\nconsole.log('ran', process.argv.slice(2).join(','));\n",
    },
  },
  // Declared (Node's side): any absolute `…/node` runs with node, present or not (compat shell.md
  // «Running a file»; backlog shell/shebang-node-interpreter-not-checked); the execute bit is not read.
  nodeDeclared: (stdout) => stdout.replace(/-> (?:ENOENT|EACCES) ""/g, '-> 0 "ran a\\n"'),
  code: `
    const cp = require('node:child_process');
    require('node:fs').chmodSync('sb-missing', 0o755);
    require('node:fs').chmodSync('sb-noexec', 0o644);
    const run = (file, next) =>
      cp.execFile(file, ['a'], (e, out) => { console.log('execFile', file, '->', e ? e.code : 0, JSON.stringify(out)); next?.(); });
    run('./sb-missing', () => run('./sb-noexec'));
  `,
};

export default c;
