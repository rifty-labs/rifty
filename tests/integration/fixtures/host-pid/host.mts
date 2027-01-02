// A bare Node host, no handler of anything (B47). Beside `siblings` idle children, a guest starts a
// server through `sh` `launches` times and stops each with `kill()`, as a supervisor. argv:
// launches, siblings. One line per event on stdout; `host exits` last, unless the host dies first.
import './no-real-signal.mjs';
import { installChildCommandExecutor } from '../../../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../../../packages/shell/src/child-commands.ts';
import {
  MemoryFsSync,
  linkView,
  setSyncMirror,
} from '../../../../packages/vfs/src/internal/index.ts';

const say = (line: string) => process.stdout.write(`${line}\n`);
const launches = Number(process.argv[2]);
const siblings = Number(process.argv[3]);
const fs = new MemoryFsSync();
const view = linkView(fs);
const put = (name: string, text: string) =>
  fs.writeFileSync(`/w/${name}`, new TextEncoder().encode(text));
fs.mkdirSync('/w', { recursive: true });
put('idle.cjs', `process.stdin.on('end', () => process.exit(7)); process.stdin.resume();`);
put(
  'server.cjs',
  `console.log('server ' + process.pid + ' ppid ' + process.ppid); setTimeout(() => {}, 1000);`,
);
put(
  'guest.cjs',
  `const { spawn } = require('node:child_process'); let n = 0;
console.log('guest ' + process.pid + ' ppid ' + process.ppid);
const next = () => {
  if (n++ >= ${launches}) return console.log('done');
  const c = spawn('sh', ['-c', 'echo "sh $$"; node server.cjs; echo over'], { stdio: ['ignore', 'pipe', 'inherit'] });
  c.stdout.on('data', (d) => { process.stdout.write(String(d)); if (String(d).includes('server') && !c.killed) { console.log('sh ' + c.pid + ' stopped'); c.kill('SIGTERM'); } });
  c.on('exit', () => next());
};
next();`,
);
await import('../../../../packages/runtime-js/src/builtins/index.ts');
await import('../../../../packages/runtime-js/src/module-loader/loader.ts');
setSyncMirror(view);
installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
const { spawn } = await import('../../../../packages/runtime-js/src/builtins/child_process.ts');

say(`host ${process.pid}`);
const ended = (child: ReturnType<typeof spawn>, name: string) =>
  new Promise<void>((done) =>
    child.on('exit', (code, signal) => {
      say(`${name} ${child.pid} exit ${code} ${signal}`);
      done();
    }),
  );
const idle = Array.from({ length: siblings }, () =>
  spawn('node', ['idle.cjs'], { cwd: '/w', stdio: ['pipe', 'ignore', 'inherit'] }),
);
const guest = spawn('node', ['guest.cjs'], { cwd: '/w', stdio: ['ignore', 'pipe', 'inherit'] });
guest.stdout?.on('data', (chunk: unknown) => process.stdout.write(String(chunk)));
const guard = setTimeout(() => {
  say('host gave up after 30 s');
  process.exit(3);
}, 30_000);
const siblingsEnded = idle.map((child) => ended(child, 'sibling'));
await ended(guest, 'guest');
for (const child of idle) child.stdin?.end();
await Promise.all(siblingsEnded);
clearTimeout(guard);
say('host exits');
