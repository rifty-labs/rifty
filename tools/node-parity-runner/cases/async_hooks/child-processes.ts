/** The files and the program of `child-processes*.case.ts`: one, whatever runs the children. */
export const files = {
  'project/cat.js':
    "process.stdin.on('data', (d) => process.stdout.write('' + d)); process.stdin.on('end', () => process.stderr.write('1'));",
  'project/echo.js': "process.on('message', (m) => { process.send(m); process.disconnect(); });",
  'project/store.js':
    "const S = new (require('async_hooks').AsyncLocalStorage)(); S.run('child', async () => { await 1; console.log(S.getStore()); });",
  'project/print.js': "process.stdout.write('1');",
};

export const program = `
  const { AsyncLocalStorage } = require('node:async_hooks');
  const { exec, execFile, fork, spawn } = require('node:child_process');
  const { promisify } = require('node:util');
  const S = new AsyncLocalStorage();
  const g = () => S.getStore();
  const own = (fn) => S.run('own', fn);
  const heard = (names, last) => new Promise((resolve) => {
    const seen = {};
    const on = (name) => () => {
      (seen[name] ??= new Set()).add(g());
      if (name === last) setTimeout(() => resolve(Object.keys(seen).sort().map((k) => k + '=' + [...seen[k]]).join(' ')), 5);
    };
    for (const [target, events] of names) for (const e of events.split(' ')) target.on(e, on(e));
  });
  (async () => {
    console.log('exec', await own(() => new Promise((r) => exec('node print.js', (e, out) => r(out + ' ' + g())))));
    console.log('execFile', await own(() => new Promise((r) => execFile('node', ['print.js'], (e, out) => r(out + ' ' + g())))));
    console.log('promisified', await own(async () => { const { stdout } = await promisify(exec)('node print.js'); return stdout + ' ' + g(); }));
    console.log('its own', await own(() => new Promise((r) => exec('node store.js', (e, out) => r(out.trim() + ' ' + g())))));
    const child = own(() => spawn('node', ['cat.js']));
    const cat = S.run('listener', () => heard([[child, 'spawn exit close'], [child.stdout, 'data end'], [child.stderr, 'data']], 'close'));
    S.run('writer', () => { child.stdin.write('a'); setTimeout(() => child.stdin.end('b'), 20); });
    console.log('spawn', await cat);
    const forked = own(() => fork('echo.js', []));
    const echo = heard([[forked, 'message disconnect exit close']], 'close');
    S.run('writer', () => forked.send('x'));
    console.log('fork', await echo);
  })();
`;
