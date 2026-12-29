/** A program let go with `unref()` by a child on rifty's same-realm route finishes its work. */
import type { ParityCase } from '../../src/types.ts';

const START = {
  daemon: "cp.spawn('node', ['let-go.cjs', mark], { detached: true, stdio: 'ignore' })",
  inherit: "cp.spawn('node', ['let-go.cjs', mark], { stdio: 'inherit' })",
  exec: "cp.exec('node let-go.cjs ' + mark)",
  execFile: "cp.execFile('node', ['let-go.cjs', mark])",
  fork: "cp.fork('let-go.cjs', [mark], { stdio: 'ignore' })",
};
const child = (start: string) => `
const cp = require('node:child_process');
const mark = process.argv[2];
const c = ${start};
c.unref();
c.stdout?.unref();
c.stderr?.unref();
if (c.connected) c.disconnect();
`;
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      ...Object.fromEntries(
        Object.entries(START).map(([name, start]) => [`project/${name}.cjs`, child(start)]),
      ),
      'project/let-go.cjs':
        "setTimeout(() => require('node:fs').writeFileSync(process.argv[2], ''), 100);",
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const { existsSync } = require('node:fs');
    const run = (name) => new Promise((done) => {
      spawn('node', [name + '.cjs', 'mark-' + name], { stdio: 'inherit' }).on('exit', (code) => {
        // The program goes on after its parent in Node: no event tells of its end.
        const poll = setInterval(() => {
          if (!existsSync('mark-' + name)) return;
          clearInterval(poll);
          done(name + ' ' + code + ' finished');
        }, 10);
      });
    });
    Promise.all(${JSON.stringify(Object.keys(START))}.map(run)).then((rows) => console.log(rows.join('\\n')));
  `,
};

export default c;
