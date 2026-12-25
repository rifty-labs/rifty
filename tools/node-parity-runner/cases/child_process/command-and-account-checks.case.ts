import type { ParityCase } from '../../src/types.ts';

/**
 * What Node refuses before a start: a `command`/`file` that is not a usable string, `argv0`, `uid`
 * and `gid` of a wrong type; an account other than the caller's own is EPERM (a user's process
 * cannot change it), -1 EINVAL. Own `uid`/`gid` start the child.
 */
export default {
  setup: {
    files: {
      'project/ok.js': "console.log('ran');\n",
      'project/argv0.js': "console.log(process.argv0 === 'zz');\n",
      'project/dir/.keep': '',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const pick = (e) => [e.name, e.code, e.errno, e.syscall, e.path, e.message].join(' ; ');
const attempt = (call) => new Promise((resolve) => {
  let child;
  try {
    child = call();
  } catch (e) {
    resolve('throw ' + pick(e));
    return;
  }
  child.on('error', (e) => resolve('error ' + pick(e)));
  child.on('close', (code) => resolve('close ' + code));
});
const uid = process.getuid();
const gid = process.getgid();
(async () => {
  for (const command of [5, undefined, null, {}, '', 'ab\\0'])
    for (const route of ['exec', 'execFile', 'spawn', 'spawnSync', 'execFileSync'])
      console.log(route, command, await attempt(() => cp[route](command)));
  console.log('arg nul', await attempt(() => cp.spawn('node', ['a', 'b\\0'])));
  for (const [name, options] of Object.entries({
    'uid own': { uid, gid }, 'uid other': { uid: uid + 1 }, 'uid negative': { uid: -1 },
    'uid type': { uid: 'abc' }, 'uid fraction': { uid: 1.5 }, 'uid range': { uid: 2 ** 32 },
    'uid null': { uid: null, gid: null, argv0: null },
    'gid other': { gid: gid + 1 }, 'gid type': { gid: '1' }, 'argv0 type': { argv0: 5 },
    'uid and cwd': { uid: uid + 1, cwd: 'absent' },
  })) {
    console.log('spawn', name, await attempt(() => cp.spawn('node', ['ok.js'], options)));
    console.log('execFile', name, await attempt(() => cp.execFile('node', ['ok.js'], options)));
    console.log('exec', name, await attempt(() => cp.exec('node ok.js', options)));
    if (name === 'uid own' || name === 'uid null') continue;
    console.log('spawnSync', name, await attempt(() => {
      throw cp.spawnSync('definitely-missing-cmd', options).error;
    }));
  }
  // execFile checks argv0 and does not hand it on.
  const argv0 = 'zz';
  const named = (e, out) => console.log(e?.message ?? out.trim());
  await attempt(() => cp.exec('node argv0.js', { argv0 }, named));
  await attempt(() => cp.execFile('node', ['argv0.js'], { argv0 }, named));
  for (const options of [{ uid: uid + 1 }, { gid: -1 }, { uid: 'abc' }, { argv0: 5, uid: 'abc' }, { cwd: 'absent', uid: 0 }])
    for (const route of ['execSync', 'execFileSync'])
      console.log(route, Object.keys(options).join(), await attempt(() => cp[route]('node', options)));
  for (const command of [5, '', 'ab\\0']) console.log('execSync', command, await attempt(() => cp.execSync(command)));
  for (const route of ['exec', 'execFile', 'spawn'])
    for (const shell of ['', 'a\\0'])
      console.log(route, 'shell', shell, await attempt(() => cp[route]('pwd', { shell })));
  console.log('exec empty', await attempt(() => cp.exec('', { timeout: -1 })));
  for (const route of ['exec', 'execFile'])
    for (const options of [{ argv0: 5, timeout: -1 }, { cwd: 5, signal: null }])
      console.log(route, Object.keys(options).join(), await attempt(() => cp[route]('node', options)));
  // A start error carries the arguments as given.
  for (const options of [{ cwd: 'absent' }, {}]) {
    const file = options.cwd ? 'node' : 'definitely-missing-cmd';
    await attempt(() => cp.spawn(file, [42, null], options).on('error', (e) => console.log(e.spawnargs)));
    console.log(cp.spawnSync(file, [42, null], options).error.spawnargs);
  }
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 8,
} satisfies ParityCase;
