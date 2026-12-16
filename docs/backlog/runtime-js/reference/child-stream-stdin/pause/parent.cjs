const { spawn } = require('node:child_process');
const moments = [
  'io-immediate',
  'timer-immediate',
  'now',
  'microtask',
  'tick',
  'immediate',
  'data',
  'data-tick',
  'readable',
  'read2',
  'resume-m',
  'resume-tm',
  'resume-mtm',
  'read2-m',
  'read2-tm',
  'read2-mtm',
];
function run(mode, moment, then) {
  return new Promise((resolve) => {
    const c = spawn('node', ['probe.cjs', moment, then, process.argv[3] || '']);
    let out = '';
    let err = '';
    let stopped = false;
    const stop = () => {
      stopped = true;
      c.kill();
    };
    let timer = setTimeout(stop, 10000);
    c.stdout.on('data', (b) => {
      if (!out) {
        clearTimeout(timer);
        timer = setTimeout(stop, 650);
      }
      out += b;
    });
    c.stderr.on('data', (b) => {
      err += b;
    });
    c.stdin.on('error', () => {});
    if (mode === 'open-data') c.stdin.write('abc');
    if (mode === 'closed') c.stdin.end('abc');
    c.on('close', (code, signal) => {
      clearTimeout(timer);
      console.log(
        `@${[
          mode,
          moment,
          then,
          stopped ? 'held' : `exit=${signal || code}`,
          out.trim(),
          err.split('\n')[0],
        ].join('|')};`,
      );
      resolve();
    });
  });
}
(async () => {
  for (const moment of moments) {
    if (!process.argv[2] && moment.endsWith('-immediate')) continue;
    if (process.argv[2] && moment !== process.argv[2]) continue;
    for (const mode of ['open', 'open-data', 'closed']) {
      for (const then of ['none', 'resume', 'read', 'iterate']) {
        if (process.argv[3] && (mode === 'open' || then === 'resume')) continue;
        await run(mode, moment, then);
      }
    }
  }
})();
