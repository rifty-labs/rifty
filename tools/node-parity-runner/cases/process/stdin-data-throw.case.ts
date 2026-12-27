import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 5,
  cwd: '/project',
  setup: {
    files: {
      'project/child.js': `
        const mode = process.argv[2];
        const input = process.stdin;
        if (mode !== 'fatal') process.on('uncaughtException', e => {
          console.log(e.message);
          // Node polls the closed pipe on: it would not end by itself.
          if (mode === 'closed') process.exit();
        });
        if (mode === 'pause') input.setEncoding('utf8');
        const listen = () => input.on('data', chunk => {
          if (mode === 'pause') {
            input.pause();
            setTimeout(() => { console.log('resume'); input.resume(); }, 10);
          }
          if (mode === 'closed') require('node:fs').closeSync(0);
          throw new Error(typeof chunk + ':' + chunk);
        });
        // Late, the listener finds the byte and the end there: no later notice restarts the reads.
        if (mode === 'once') setTimeout(listen, 300);
        else listen();
        input.on('end', () => {
          if (mode === 'multi') throw new Error('end throw');
          console.log('end');
        });
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const run = mode => new Promise(resolve => {
      const child = spawn(process.execPath, ['child.js', mode]);
      let out = '', err = '';
      const more = mode === 'multi' || mode === 'pause';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        out += chunk;
        // Wait for the first report so the two writes cannot coalesce.
        if (more && out.includes(':a\\n') && !child.stdin.writableEnded) {
          child.stdin.end(mode === 'pause' ? '€' : 'b');
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
      child.on('close', (code, signal) => {
        const report = err.match(/^Error: .*$/m)?.[0] ?? (err || '-');
        console.log(mode, code, signal, out.trim().replaceAll('\\n', '|') || '-', report);
        resolve();
      });
      if (more) child.stdin.write('a');
      else child.stdin.end('a');
    });
    (async () => {
      for (const mode of ['once', 'multi', 'pause', 'closed', 'fatal']) await run(mode);
    })();
  `,
  // The parity Worker's error event carries Error.message alone (ADR-0571,
  // backlog/runtime-js/browser-host-realm-uncaught-fatal-report). Pin both reports.
  nodeDeclared: (stdout) => {
    if (!stdout.endsWith('fatal 1 null - Error: object:a\n')) throw new Error(stdout);
    return stdout.replace('fatal 1 null - Error: object:a', 'fatal 1 null - object:a');
  },
  expected: [
    'once 0 null object:a|end -',
    'multi 0 null object:a|object:b|end throw -',
    'pause 0 null string:a|resume|string:€|resume|end -',
    'closed 0 null object:a -',
    'fatal 1 null - object:a',
  ].join('\n'),
} satisfies ParityCase;
