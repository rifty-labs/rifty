import type { ParityCase } from '../../src/types.ts';

const kid = `
process.on('message', m => console.log('kid message', m));
process.on('disconnect', () => console.log('kid disconnect', process.connected));
console.log('kid main', process.connected);
`;

// Once it runs, a program from stdin reads the end behind what its listeners queue, as a file does.
const running = `
process.on('message', () => setImmediate(() => console.log('immediate', process.connected)));
process.on('disconnect', () => console.log('disconnect', process.connected));
console.log('up');
`;

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
  cwd: '/project',
  setup: {
    files: {
      'project/start-ipc.cjs': kid,
      'project/start-ipc.mjs': kid,
      'project/pre.cjs':
        "console.log('pre', process.connected); process.on('message', m => console.log('pre message', m, process.connected)); process.stdin.once('end', () => console.log('end', process.connected));",
      // What a message's listener queues comes before the end sent with it (Chromium: `child-programs`).
      'project/start-work.cjs': `
process.on('message', m => setImmediate(() => console.log('work', m, process.connected)));
process.on('disconnect', () => { console.log('disconnect'); process.exit(); });
`,
      // The ticks of a message's listener come before the end the parent sent behind it.
      'project/pre-nested.cjs':
        "process.once('message', () => process.nextTick(() => process.once('message', m => console.log('second', m))));",
      // The program runs in the turn that ends fd 0.
      'project/exit.cjs': "process.stdin.once('end', () => setImmediate(() => process.exit(7)));",
    },
  },
  code: `
const { spawn } = require('node:child_process');
const source = require('node:fs').readFileSync('start-ipc.cjs', 'utf8');
(async () => {
  for (const args of [['start-work.cjs'], ['start-ipc.cjs'], ['start-ipc.mjs'], ['-e', source], ['-'], ['-r', './pre.cjs', '-']]) {
    const child = spawn(process.execPath, args, { stdio: ['pipe','pipe','pipe','ipc'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stdin.end(args.at(-1) === '-' ? source : '');
    child.send('a');
    child.disconnect();
    await new Promise(resolve => child.stdout.once('end', resolve));
    console.log(args.length, args[0], JSON.stringify(out));
  }
  const nested = spawn(process.execPath, ['-r', './pre-nested.cjs', '-'], { stdio: ['pipe','pipe','pipe','ipc'] });
  let lines = '';
  nested.stdout.on('data', d => { lines += d; });
  nested.stdin.end("console.log('main', process.connected)");
  nested.send(1);
  nested.send(2);
  nested.disconnect();
  await new Promise(resolve => nested.stdout.once('end', resolve));
  console.log('nested', JSON.stringify(lines));
  for (const stdio of ['pipe', ['pipe','pipe','pipe','ipc']]) {
    const child = spawn(process.execPath, ['-r', './exit.cjs', '-'], { stdio });
    child.stdout.on('data', d => console.log('exit', String(d)));
    child.stdin.end("console.log('main')");
    console.log(await new Promise(resolve => child.once('close', resolve)));
  }
  const child = spawn(process.execPath, ['-'], { stdio: ['pipe','pipe','pipe','ipc'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdout.once('data', () => { child.send('a'); child.disconnect(); });
  child.stdin.end(${JSON.stringify(running)});
  await new Promise(resolve => child.stdout.once('end', resolve));
  console.log('running', JSON.stringify(out));
})();
`,
} satisfies ParityCase;
