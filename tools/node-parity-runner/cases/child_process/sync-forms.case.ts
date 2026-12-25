import { syncChildCase } from '../../src/sync-child-case.ts';

const OUTER = `try {
  require('node:child_process').execSync('node -p "process.env.KEY" && node err.cjs && exit ' + process.argv[2],
    { cwd: process.cwd(), stdio: 'pipe', env: { ...process.env, KEY: 'value' } });
} catch (e) {
  console.log(JSON.stringify([e.message, e.status, String(e.stdout), String(e.stderr)]));
  process.exitCode = e.status;
}`;

/**
 * `spawnSync`, `execFileSync`, `execSync`: what each returns or throws, by option and by the way
 * the child ended. Real pids are not compared, only that there is one.
 */
export default syncChildCase(
  `
const cp = require('node:child_process');
const text = (v) => Buffer.isBuffer(v) ? 'B:' + v : v === undefined ? 'undefined' : v;
const plain = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k,
  k === 'pid' ? v > 0 : v instanceof Error ? v.message : Array.isArray(v) ? v.map(text) : text(v)]));
const row = (name, run) => {
  try {
    const v = run();
    const value = v && typeof v === 'object' && !Buffer.isBuffer(v) ? plain(v) : text(v);
    console.log(name, JSON.stringify(value));
  } catch (e) {
    console.log(name, 'THROW', e.name, e.code, JSON.stringify(e.message), JSON.stringify(plain(e)));
  }
};
const wait = 'setTimeout(()=>{},9e3)';

// The result.
row('exec', () => cp.execSync('echo hi'));
row('exec-encoding', () => cp.execSync('echo hi', { encoding: 'utf8' }));
row('exec-ignore', () => cp.execSync('echo hi', { stdio: 'ignore' }));
row('exec-null-options', () => cp.execSync('echo hi', null));
row('spawn', () => cp.spawnSync('echo', ['a  b', "it's"]));
row('spawn-node', () => cp.spawnSync('node', ['-p', '1+1'], { encoding: 'utf8' }));
row('spawn-exec-path', () => cp.spawnSync('node', ['--version']).status);
row('spawn-ignore', () => cp.spawnSync('echo', ['hi'], { stdio: 'ignore' }));
row('spawn-mixed', () => cp.spawnSync('sh', ['-c', 'echo o; ls nope'], { stdio: ['ignore', 'pipe', 'ignore'] }));
row('file', () => cp.execFileSync('node', ['-p', '1'], { encoding: 'utf8' }));

// Options.
row('input', () => cp.spawnSync('cat', { input: 'h\\u00e9y', encoding: 'utf8' }));
row('input-bytes', () => cp.execSync('cat', { input: new Uint8Array([104, 105]) }));
row('input-node', () => cp.execFileSync('node', ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'piped' }));
row('no-input', () => cp.execSync('cat'));
row('input-ignored', () => cp.spawnSync('cat', { input: 'x', stdio: ['ignore', 'pipe', 'pipe'] }));
row('cwd', () => cp.execSync('cat here.txt', { cwd: 'sub' }));
row('env', () => cp.execSync('echo $A-$B', { env: { PATH: process.env.PATH, A: 'one', B: 2 } }));
row('shell-true', () => cp.spawnSync('echo a && echo b', { shell: true, encoding: 'utf8' }));
row('shell-file', () => cp.execFileSync('echo x | cat', { shell: true, encoding: 'utf8' }));
row('nested', () => cp.execSync('node -p "1+1" && echo done', { encoding: 'utf8' }));

// A child that failed.
row('exec-code', () => cp.execSync('echo out; node err.cjs; exit 3', { stdio: 'pipe' }));
row('exec-code-encoding', () => cp.execSync('echo out; exit 3', { encoding: 'utf8', stdio: 'pipe' }));
row('exec-stderr', () => cp.execSync('node err.cjs; exit 4'));
row('exec-stderr-ok', () => cp.execSync('node err.cjs'));
row('exec-missing', () => { try { cp.execSync('nope_x', { stdio: 'pipe' }); } catch (e) { return [e.status, e.code]; } });
row('file-code', () => cp.execFileSync('node', ['-e', 'process.stderr.write("E");process.exitCode=2'], { stdio: 'pipe' }));
row('file-code-bom', () => cp.execFileSync('node', ['-e', 'process.stderr.write("\\ufeffE");process.exitCode=2'], { stdio: 'pipe' }));
row('spawn-code', () => cp.spawnSync('node', ['-e', 'process.exit(3)']));
row('spawn-signal', () => cp.spawnSync('node', ['-e', 'process.kill(process.pid,"SIGTERM");' + wait]));

// Two levels, as jest's resolver gets its binding: a child on this process's own stdout runs a
// command itself, reads why it failed and passes the code on.
row('two-levels', () => cp.execFileSync('node', ['outer.cjs', '5'], { stdio: 'inherit' }));

// One that never started.
row('spawn-missing', () => cp.spawnSync('nope_x', ['a']));
row('file-missing', () => cp.execFileSync('nope_x', ['a']));
row('cwd-missing', () => cp.spawnSync('echo', ['a'], { cwd: '/nope' }));

// Limits.
row('timeout', () => cp.spawnSync('node', ['-e', wait], { timeout: 700 }));
row('timeout-signal', () => cp.spawnSync('node', ['-e', wait], { timeout: 700, killSignal: 'SIGKILL' }));
row('timeout-throws', () => cp.execFileSync('node', ['-e', wait], { timeout: 700 }));
row('timeout-exec', () => cp.execSync('sleep 9', { timeout: 700 }));
row('timeout-exec-signal', () => cp.execSync('sleep 9; echo late', { timeout: 700, killSignal: 'SIGKILL' }));
row('max-buffer', () => cp.spawnSync('node', ['-e', 'process.stdout.write("x".repeat(20));' + wait], { maxBuffer: 10 }));
row('max-buffer-exact', () => cp.spawnSync('node', ['-e', 'process.stdout.write("x".repeat(10))'], { maxBuffer: 10 }));
row('unread-input', () => cp.spawnSync('true', { input: 'x'.repeat(1e6) }));
const big = cp.spawnSync('node', ['-e', 'process.stdin.pipe(process.stdout)'], { input: Buffer.alloc(3e6, 'abc'), maxBuffer: Infinity });
console.log('big', big.status, big.stdout.length, big.stdout.equals(Buffer.alloc(3e6, 'abc')));

// Many small writes, one write past \`maxBuffer\`: it ends at the read that passed it.
row('small-writes', () => { const r = cp.spawnSync('node', ['small.cjs'], { maxBuffer: Infinity }); return [r.status, r.stdout.length, r.stderr.length]; });
row('max-buffer-cut', () => { const r = cp.spawnSync('node', ['-e', 'process.stdout.write("x".repeat(1500000));' + wait], { maxBuffer: 10 }); return [r.error.code, r.stdout.length > 10 && r.stdout.length <= 65536]; });
// A call too large to start keeps its input to itself.
try { cp.spawnSync('cat', ['z'.repeat(3e6)], { input: 'old' }); } catch {}
row('input-after-refused', () => cp.spawnSync('cat', { input: 'new' }));
row('no-input-after-refused', () => cp.execSync('cat'));

// Values a program passes as they are.
row('args-numbers', () => cp.spawnSync('echo', [123, true]));
row('args-numbers-node', () => cp.execFileSync('node', ['argv.cjs', 5], { encoding: 'utf8' }));
row('args-numbers-missing', () => cp.spawnSync('nope_x', [5]).error.spawnargs);
const sub = process.cwd() + '/sub';
row('cwd-url', () => cp.execSync('cat here.txt', { cwd: require('node:url').pathToFileURL(sub) }));
row('cwd-buffer', () => cp.execSync('cat here.txt', { cwd: Buffer.from(sub) }));
row('own-account', () => cp.execSync('echo hi', { uid: process.getuid(), gid: process.getgid() }));
row('cwd-empty', () => cp.spawnSync('echo', ['a'], { cwd: '' }));

// Refused arguments.
for (const [name, options] of Object.entries({
  timeout: { timeout: -1 }, maxBuffer: { maxBuffer: -1 }, killSignal: { killSignal: 'bad' },
  input: { input: {} }, ipc: { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }, encoding: { encoding: 'bad' }, cwd: { cwd: 5 }, cwdNul: { cwd: 'a\\0b' },
})) row('bad-' + name, () => cp.spawnSync('echo', ['a'], options));
row('bad-command', () => cp.execSync(1));
row('bad-file', () => cp.spawnSync(1));
row('empty-file', () => cp.spawnSync(''));
row('nul-file', () => cp.spawnSync('a\\0b'));
`,
  {
    setup: {
      files: {
        'sub/here.txt': 'in sub\n',
        'err.cjs': "process.stderr.write('err\\n')",
        'outer.cjs': OUTER,
        'argv.cjs': 'console.log(process.argv.slice(2))',
        'small.cjs':
          "for (let i = 0; i < 1e5; i++) { process.stdout.write('a'); process.stderr.write('b'); }",
      },
    },
    stderr: true,
    expectedPhysicalWorkers: 24,
  },
);
