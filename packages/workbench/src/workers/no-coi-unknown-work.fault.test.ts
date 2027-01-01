/**
 * Work whose owner no frame tells (an engine callback: a web stream's, a `MessagePort`'s), cut by a command's end
 * while the page's answer begun beside that command is unfinished (ADR-0748 §3). It may have been that answer's,
 * which would then never end: the realm goes, as before owners. The command's own work cut so costs nothing.
 * Each row kills or keeps a realm, so each is a process of its own.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const PACKAGE = fileURLToPath(new URL('../..', import.meta.url));
const WAIT = 'await new Promise((r) => setTimeout(r, 40))';
/** What the page's answer goes on over, until it ends with `|`. */
const ANSWERS = {
  'its timers': `let n = 0; const t = setInterval(() => { s.write('x'); if (++n === 8) { clearInterval(t); s.end('|'); } }, 40);`,
  'a web stream': `let n = 0; const source = new ReadableStream({ async pull(c) { ${WAIT}; if (++n > 8) c.close(); else c.enqueue(new TextEncoder().encode('x')); } });
(async () => { for await (const chunk of source) s.write(chunk); s.end('|'); })();`,
  'a MessagePort': `let n = 0; const { port1, port2 } = new MessageChannel();
port2.onmessage = () => setTimeout(() => { s.write('x'); if (++n === 8) { port2.close(); s.end('|'); } else port1.postMessage(0); }, 40); port1.postMessage(0);`,
  'an event target': `let n = 0; const target = new EventTarget(); const { port1, port2 } = new MessageChannel(); port2.onmessage = () => { port2.close(); target.dispatchEvent(new Event('go')); };
target.addEventListener('go', () => { const t = setInterval(() => { s.write('x'); if (++n === 8) { clearInterval(t); s.end('|'); } }, 40); }); port1.postMessage(0);`,
  nothing: undefined,
};
const LIVES = "console.log('up'); setInterval(() => {}, 1000);";
/** Each with work of its own left as it ends; `stop`: by Ctrl-C. */
const COMMANDS = {
  'stopped with a timer': { file: 'main.cjs', source: LIVES, stop: true },
  'an ES module stopped with a timer': { file: 'main.mjs', source: LIVES, stop: true },
  'that exits with a timer': {
    file: 'main.cjs',
    source: `${LIVES} setTimeout(() => process.exit(3), 80);`,
    stop: false,
  },
  // A timer due meanwhile fires in the turns of the end itself.
  'that exits with a timer, its listener slow': {
    file: 'main.cjs',
    source: `process.on('exit', () => { const until = Date.now() + 100; while (Date.now() < until); }); ${LIVES} setTimeout(() => process.exit(3), 80);`,
    stop: false,
  },
  "whose 'exit' listener arms one": {
    file: 'main.cjs',
    source:
      "console.log('up'); process.on('exit', () => setTimeout(() => {}, 5)); setTimeout(() => {}, 80);",
    stop: false,
  },
  'that exits with a timer of its port': {
    file: 'main.cjs',
    source:
      "const { port1, port2 } = new MessageChannel(); port2.onmessage = () => { setInterval(() => {}, 1000); console.log('up'); setTimeout(() => process.exit(3), 80); }; port1.postMessage(0);",
    stop: false,
  },
};
type Row = [keyof typeof ANSWERS, keyof typeof COMMANDS, 'whole' | 'goes' | 'none'];

it.each<Row>([
  ['its timers', 'stopped with a timer', 'whole'],
  ['its timers', 'an ES module stopped with a timer', 'whole'],
  ['its timers', 'that exits with a timer', 'whole'],
  ['its timers', "whose 'exit' listener arms one", 'whole'],
  ['a web stream', 'stopped with a timer', 'goes'],
  ['a web stream', 'an ES module stopped with a timer', 'goes'],
  ['a web stream', 'that exits with a timer', 'goes'],
  ['a web stream', "whose 'exit' listener arms one", 'whole'],
  ['a MessagePort', 'stopped with a timer', 'goes'],
  ['a MessagePort', 'that exits with a timer', 'goes'],
  ['a MessagePort', 'that exits with a timer, its listener slow', 'goes'],
  ['an event target', 'stopped with a timer', 'goes'],
  ['its timers', 'that exits with a timer, its listener slow', 'whole'],
  ['nothing', 'that exits with a timer', 'none'],
  ['nothing', 'that exits with a timer of its port', 'none'],
])(
  'the page answers over %s, a command %s: the answer and its realm',
  { timeout: 30_000 },
  (way, how, want) => {
    const { file, source, stop } = COMMANDS[how];
    const code = `import { dispatchToPort } from '@riftydev/net';
import { openProgramNet } from '@riftydev/net/internal/builtins';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { install, list } from './src/workers/no-coi-owner-program.ts';
import { runNoCoiProjectCommand } from './src/workers/no-coi-project-command.ts';
const later = globalThis.setTimeout.bind(globalThis), write = process.stdout.write.bind(process.stdout), exit = process.exit.bind(process);
const target = new EventTarget();
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[name] ??= target[name].bind(target);
// The Worker's own 'error', which a Node host tells its process.
process.on('uncaughtException', (error) => { target.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { error, message: error?.message })); });
const fs = new MemoryFsSync(); fs.mkdirSync('/project', { recursive: true }); setSyncMirror(fs);
const { runtime } = install(list);
const answers = ${JSON.stringify(ANSWERS[way] ?? '')};
await runtime.evaluate({ id: 1, code: \`const server = require('node:http').createServer((q, s) => { s.write('h'); \${answers} });
await new Promise((listening) => server.listen(0, listening)); globalThis.pagePort = server.address().port; void 0\` }, () => {});
fs.writeFileSync('/project/${file}', new TextEncoder().encode(${JSON.stringify(source)}));
const stop = new AbortController(); let up; const started = new Promise((done) => { up = done; });
const run = runNoCoiProjectCommand({ project: { root: '/project' }, command: 'node ${file}', cwd: '/project', env: {} }, stop.signal,
  { fs, flush: async () => 'memory', effects: () => 'unknown', openProgramNet, onOutput(chunk) { if (chunk.includes('up')) up(); } });
await started;
let body = '';
if (answers !== '') {
  const answer = await dispatchToPort(globalThis.pagePort, new Request('http://localhost:' + globalThis.pagePort + '/'));
  const reader = answer.body.getReader(), decoder = new TextDecoder();
  body = decoder.decode((await reader.read()).value);
  void (async () => { for (let read = await reader.read(); !read.done; read = await reader.read()) body += decoder.decode(read.value); })().catch(() => {});
  await new Promise((done) => later(done, 60)); // the next step of the answer is armed
}
if (${stop}) stop.abort();
const { exitCode, requiresTermination = false } = await run;
if (!requiresTermination && answers !== '') for (let n = 0; n < 100 && !body.endsWith('|'); n++) await new Promise((done) => later(done, 30));
write(JSON.stringify({ exitCode, goes: requiresTermination, whole: body.endsWith('|') })); exit(0);`;
    const child = spawnSync(
      fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url)),
      ['--input-type=module', '--eval', code],
      { cwd: PACKAGE, encoding: 'utf8' },
    );
    expect(JSON.parse(child.stdout || JSON.stringify(child.stderr))).toEqual({
      exitCode: stop ? 130 : how.startsWith('that exits') ? 3 : 0,
      goes: want === 'goes',
      whole: want === 'whole',
    });
  },
);
