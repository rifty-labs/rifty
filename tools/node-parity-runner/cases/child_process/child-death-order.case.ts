/**
 * The dead is heard behind its parent's own signal (ADR-0749 §6): a Ctrl-C to the group (`timeout`),
 * and a child killed with the parent's own SIGINT from a callback of nested timers (HTML clamps them).
 * Node: the listener first, 20/20; the flag its 4 turns set is up at the child's 'exit', 19–20/20.
 */
import type { ParityCase } from '../../src/types.ts';

const P = `const { spawn } = require('node:child_process');
const mode = process.argv[2];
const imm = (n, f) => (n === 0 ? f() : setImmediate(() => imm(n - 1, f)));
const said = [];
let flag = false;
const kid = spawn('node', ['kid.js']);
kid.on('exit', () => said.push('exit flag ' + flag));
kid.on('close', () => process.stdout.write(mode + ': ' + said.join('; ') + '\\n', () => process.exit(0)));
process.on('SIGINT', () => { if (!said.includes('int')) said.push('int'); imm(4, () => { flag = true; }); });
kid.stdout.once('data', () => {
  if (mode === 'group') { process.stdout.write('ready\\n'); return; }
  const nest = (n) => (n === 0 ? act() : setTimeout(() => nest(n - 1), 0));
  const act = () => {
    if (mode === 'nested-kid-first') { process.kill(kid.pid); process.kill(process.pid, 'SIGINT'); }
    else { process.kill(process.pid, 'SIGINT'); process.kill(kid.pid); }
  };
  nest(6);
});
setInterval(() => {}, 1000);
`;

export default {
  cwd: '/project',
  stdin: [],
  drainCapMs: 10_000,
  setup: {
    files: {
      'project/kid.js': `process.stdout.write('up'); setInterval(() => {}, 1000);`,
      'project/p.js': P,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const run = (argv) => new Promise((resolve) => {
      const c = spawn(argv[0], argv.slice(1));
      let out = '';
      c.stdout.on('data', (b) => (out += b));
      c.on('close', () => resolve(out.split('\\n').filter((l) => l && l !== 'ready').join('')));
    });
    (async () => {
      console.log(await run(['timeout', '-s', 'INT', '1', 'node', 'p.js', 'group']));
      console.log(await run(['node', 'p.js', 'nested-kid-first']));
      console.log(await run(['node', 'p.js', 'nested-self-first']));
    })();
  `,
} satisfies ParityCase;
