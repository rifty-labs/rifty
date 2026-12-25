const { spawn, spawnSync } = require('node:child_process');
const [mode, spec] = process.argv.slice(2);
const [own, ...rest] = spec.split(',');
const level = Number(process.env.LV || 1);
const say = (text) => console.log(`L${level} ${text}`);
process.on('exit', (code) => say(`exit ${code}`));
const timer = setInterval(() => {}, 1000);
const on = (signal, run) =>
  process.on(signal, (name) => {
    say(`got ${name}`);
    run();
  });
const TERMINAL = ['SIGINT', 'SIGTERM', 'SIGHUP'];
if (own === 'x') for (const s of TERMINAL) on(s, () => setTimeout(() => process.exit(3), 1000));
if (own === 'n') for (const s of TERMINAL) on(s, () => clearInterval(timer));
if (own === 'q') on('SIGQUIT', () => setTimeout(() => process.exit(4), 1000));
if (rest.length === 0) say('RD');
else {
  const env = { ...process.env, LV: String(level + 1) };
  const args = [__filename, mode, rest.join(',')];
  const line = `node ${args.join(' ')}`;
  const sees = (code, signal) => {
    say(`sees ${code} ${signal}`);
    clearInterval(timer);
  };
  const stdio = 'inherit';
  if (mode === 'sync') {
    const r = spawnSync('node', args, { stdio, env });
    sees(r.status, r.signal);
  } else if (mode === 'shell') spawn(line, { stdio, env, shell: true }).on('exit', sees);
  else if (mode === 'npm')
    spawn('npm', ['run', '-s', 'm', '--', 'direct', rest.join(',')], { stdio, env }).on(
      'exit',
      sees,
    );
  else spawn('node', args, { stdio, env }).on('exit', sees);
}
