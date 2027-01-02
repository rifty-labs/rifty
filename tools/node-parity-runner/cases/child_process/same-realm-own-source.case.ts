import type { ParityCase } from '../../src/types.ts';

/** A same-realm child compiles its file's own text, not what `Function#toString` shows of it: its `ªmport` stays. */
const c: ParityCase = {
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.js':
        "const ªmport = (x) => 'own ' + x; const ªunction = (x) => 'mine ' + x; console.log(ªmport(1), ªunction(2));\n",
    },
  },
  code: `
    const child = require('node:child_process').fork('./child.js', [], { silent: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.on('close', (code) => console.log(code, JSON.stringify(out)));
  `,
};

export default c;
