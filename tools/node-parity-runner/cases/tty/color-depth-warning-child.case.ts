import type { ParityCase } from '../../src/types.ts';

/**
 * A child whose env sets FORCE_COLOR beside NO_COLOR and NODE_DISABLE_COLORS: its default
 * `process.env` read (`getColorDepth()`, `hasColors()`, `util.styleText`) warns once, on its stderr,
 * in Node's default writer's text (pid masked). Strings only: FORCE_COLOR colours a console number
 * (the console's colorMode, `backlog/terminal/console-auto-colour`).
 */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  // Declared: the hint names `process.argv0`, rifty's 'rifty' (`machine-identity.ts`).
  nodeDeclared: (stdout) =>
    stdout.replace('(Use `node --trace-warnings', '(Use `rifty --trace-warnings'),
  cwd: '/project',
  setup: {
    files: {
      'project/child.cjs': `
        const p = require('tty').WriteStream.prototype;
        const u = require('util');
        const depth = [p.getColorDepth(), p.hasColors(), p.getColorDepth()].join(' ');
        process.stdout.write(depth + ' ' + JSON.stringify(u.styleText('red', 'x')) + '\\n');
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const process = require('node:process');
    const env = { FORCE_COLOR: '1', NO_COLOR: '1', NODE_DISABLE_COLORS: '1' };
    const child = spawn(process.execPath, ['child.cjs'], { cwd: process.cwd(), env });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (code) => {
      console.log('code', code);
      console.log('stdout', JSON.stringify(out));
      console.log('stderr', JSON.stringify(err.replace(/^\\(node:\\d+\\)/gmu, '(node:PID)')));
    });
  `,
};

export default c;
