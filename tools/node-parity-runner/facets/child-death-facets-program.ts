/**
 * The facets of a child its parent sees around the child's death by a signal (B13(a)): action ×
 * moment × scenario × `spawn`/`fork`. A line `<cell> => <what the parent saw>`; the whole line is
 * judged: the return, the callback, `'error'`, and `'disconnect'`/`'exit'`/`'close'` around the act.
 * Declared cells: `child-death-facets-declared.ts`. Every kid ends by its own timer (4 s): Node
 * leaves no orphan. A signal other than 0 goes only to this program's own child whose `'exit'` has not
 * come, and to none from inside a sibling's `'exit'`: Node has reaped the other dead by then (`sig`).
 */
export const FILES = {
  'project/kid.js': `process.stdout.write('up'); if (process.send) process.on('message', () => {}); setTimeout(() => process.exit(0), 4000);`,
  'project/ends.js': `process.stdout.write('up'); const end = () => process.exit(5); if (process.send) process.on('message', (m) => m === 'go' && end()); let s = ''; process.stdin.on('data', (d) => { s = s.slice(-1) + d; if (s.includes('go')) end(); }); setTimeout(() => process.exit(0), 4000);`,
  'project/holder.js': `const { spawn } = require('node:child_process'); const k = spawn('node', ['kid.js']); k.on('exit', () => process.stdout.write('heard ')); k.stdout.once('data', () => setTimeout(() => { if (k.exitCode === null && k.signalCode === null) process.kill(k.pid); if (process.argv[2] === 'unref') { k.unref(); for (const s of k.stdio) s.destroy(); } }, 30)); process.on('exit', () => process.stdout.write('end'));`,
};

/** What a row acts on or reads, per public member. `same`: nothing of it depends on the child's life. */
const MEMBERS: Record<string, string> = {
  pid: 'read',
  killed: 'read',
  exitCode: 'read',
  signalCode: 'read',
  connected: 'read',
  channel: 'read',
  kill: 'kill',
  send: 'send',
  disconnect: 'disconnect',
  ref: 'refs',
  unref: 'refs',
  stdin: 'wsmall',
  stdout: 'streams',
  stderr: 'streams',
  stdio: 'streams',
  'Symbol(Symbol.dispose)': 'dispose',
  spawnfile: 'same',
  spawnargs: 'same',
  spawn: 'same',
  constructor: 'same',
};
const ACTIONS = [
  'read',
  'kill',
  'kill0',
  'pidkill',
  'dispose',
  'send',
  'disconnect',
  'wsmall',
  'wbig',
  'end',
  'refs',
  'streams',
];
export const MOMENTS = ['before', 'micro', 'imm', 'exit', 'after'] as const;
export type Api = 'spawn' | 'fork';
export type Scenario = 'one' | 'pair' | 'helper';

// `probe` returns the code a signal by pid throws; `sig`: 0 where the child may be reaped (`dispose` then
// answers `there`, uncalled). `before` acts, then kills; `micro`/`imm` act after
// a microtask / a `setImmediate`; `exit` in the first child's `'exit'`; `after` 10 ms past `'close'`.
// `pair`: a second kid killed first; `helper`: a kid killed, the target ends by itself (exit 5) at a `'go'`
// on stdin or IPC; `before end`/`before disconnect` close that way: it lives, `NO-CLOSE`.
const SRC = `
const { spawn, fork } = require('node:child_process');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const imm = () => new Promise((r) => setImmediate(r));
const imms = async (n) => { for (let i = 0; i < n; i++) await imm(); };
let inExit = false; const sig = (c, s) => (inExit || c.exitCode !== null || c.signalCode !== null ? 0 : s);
const probe = (c, s = 0) => { try { return process.kill(c.pid, sig(c, s)); } catch (e) { return e.code; } };
const start = (api, f) => new Promise((r) => { const c = api === 'fork' ? fork(f, { silent: true }) : spawn('node', [f]); c.stdout.once('data', () => r(c)); });
const code = (e) => (e ? e.code || e.name : 'ok');
const ACT = {
  read: (t) => 'pid ' + probe(t) + ' killed ' + t.killed + ' code ' + t.exitCode + ' sig ' + t.signalCode + ' conn ' + t.connected + ' chan ' + (t.channel != null),
  kill: (t) => t.kill(sig(t, 'SIGTERM')) + ' killed ' + t.killed, kill0: (t) => t.kill(0), pidkill: (t) => probe(t, 'SIGTERM'),
  dispose: (t) => (sig(t, 1) || !t[Symbol.dispose] ? String(t[Symbol.dispose]()) : 'there'),
  send: (t, l) => (t.send ? t.send('x', (e) => l.push('cb ' + code(e))) : 'none'), disconnect: (t) => (t.disconnect ? String(t.disconnect()) : 'none'),
  wsmall: (t, l) => t.stdin.write('x', (e) => l.push('cb ' + code(e))), wbig: (t, l) => t.stdin.write(Buffer.alloc(1 << 20), (e) => l.push('cb ' + code(e))), end: (t, l) => { t.stdin.end('x', (e) => l.push('cb ' + code(e))); return 'ended'; },
  refs: (t) => t.unref() + ' ' + t.ref(), streams: () => '-',
};
const settle = async (kids, more = []) => {
  const closes = kids.map((c) => new Promise((r) => c.on('close', r)));
  return Promise.race([Promise.all([...closes, ...more]).then(() => ''), wait(1500).then(() => 'NO-CLOSE')]);
};
const reapHung = async (log, done, kids) => { await wait(15); if (done) { log.push(done); for (const c of kids) c.kill('SIGKILL'); } };
async function cell(api, scen, action, moment) {
  const log = []; const a = scen === 'one' ? null : await start(api, 'kid.js'); const t = await start(api, scen === 'helper' ? 'ends.js' : 'kid.js'); await wait(70);
  const kids = [a, t].filter(Boolean); const settled = settle(kids);
  for (const c of kids) { c.on('error', (e) => c === t && log.push('error ' + code(e))); c.stdin.on('error', (e) => c === t && log.push('stdin ' + code(e))); }
  if (action === 'streams') { for (const n of ['stdout', 'stderr']) for (const e of ['end', 'close']) t[n].on(e, () => log.push(n + '-' + e)); t.stdin.on('close', () => log.push('stdin-close')); t.stderr.resume(); }
  const act = () => { let r; try { r = ACT[action](t, log); } catch (e) { r = 'threw ' + code(e); } log.push('ACT ' + r); };
  t.on('disconnect', () => log.push('disconnect'));
  (a || t).once('exit', () => { inExit = true; if (moment === 'exit') act(); inExit = false; });
  t.on('exit', (c, s) => log.push('exit ' + c + ' ' + s)); t.on('close', (c, s) => log.push('close ' + c + ' ' + s));
  const kill = () => { if (a) probe(a, 'SIGTERM'); if (scen === 'helper') { if (api === 'fork') t.connected && t.send('go'); else t.stdin.writable && t.stdin.write('go'); } else probe(t, 'SIGTERM'); };
  if (moment === 'before') { act(); kill(); } else { kill(); await null; if (moment === 'micro') act(); else if (moment === 'imm') { await imm(); act(); } }
  const done = await settled;
  if (moment === 'after') { await wait(10); act(); }
  await reapHung(log, done, kids);
  return log.join('; ');
}
// Kind 4: the parent works on after its killed child's output ended, then reads the child.
async function afterEnd(api, scen, moment) {
  const log = []; const a = scen === 'one' ? null : await start(api, 'kid.js'); const t = await start(api, 'kid.js'); await wait(70);
  const kids = [a, t].filter(Boolean); let read; const readDone = new Promise((r) => (read = r)); const settled = settle(kids, [readDone]);
  t.on('disconnect', () => log.push('disconnect')); t.on('exit', (c, s) => log.push('exit ' + c + ' ' + s)); t.on('close', (c, s) => log.push('close ' + c + ' ' + s));
  t.stdout.on('end', async () => { log.push('end'); if (moment === 'end-t2') await wait(2); else await imms(moment === 'end-imm2' ? 2 : 4); log.push('ACT ' + ACT.read(t)); read(); });
  if (a) probe(a, 'SIGTERM'); probe(t, 'SIGTERM');
  await reapHung(log, await settled, kids);
  return log.join('; ');
}
// Kind 5: a sibling killed, the child ends by itself; the parent's turns take 15 ms; a 50 ms timer.
async function ownEnd(api) {
  const log = []; const a = await start(api, 'kid.js'), b = await start(api, 'ends.js'); await wait(70);
  a.on('exit', () => log.push('kid')); b.on('exit', (c) => log.push('own ' + c)); const settled = settle([a, b]);
  if (api === 'fork') b.send('go'); else b.stdin.write('go');
  probe(a, 'SIGTERM');
  let spin = true; setTimeout(() => log.push('timer50'), 50);
  const turn = () => { const t0 = performance.now(); while (performance.now() - t0 < 15); if (spin) setImmediate(turn); }; setImmediate(turn);
  const done = await settled; spin = false; await wait(60);
  await reapHung(log, done, [a, b]);
  return log.join('; ');
}`;

const program = (body: string) => `${SRC}\n(async () => { ${body} })();`;
// The runner gives each side 30 s a case. The longest, `fork-helper`: both sides together 25 s, at most 31.7 s (70 runs
// at load 3–52); one side, timed apart, at most 17.4 s on Node (20 runs) and 10.6 s on rifty (10).
const caseOf = (body: string) => ({
  cwd: '/project',
  stdin: [],
  drainCapMs: 60_000,
  setup: { files: FILES },
  code: program(body),
});

/** One api × scenario: every moment × action (no `send`/`disconnect` for `spawn`). */
export function facetsCase(api: Api, scen: Scenario) {
  const actions = ACTIONS.filter((x) => api === 'fork' || (x !== 'send' && x !== 'disconnect'));
  return caseOf(`for (const moment of ${JSON.stringify(MOMENTS)}) for (const action of ${JSON.stringify(actions)})
    console.log('${api} ${scen} ' + moment + ' ' + action + ' => ' + (await cell('${api}', '${scen}', action, moment)));`);
}

/**
 * Kinds 4 and 5: what the parent did between the child's death and its `'exit'`. Not `fork` after
 * 2 or 4 `setImmediate`: `main` races there itself (its channel's end on a host timer 0 against the
 * parent's immediates): `fork one end-imm2`/`end-imm4` gave another answer in 1 of 55 runs each.
 */
export function betweenCase() {
  return caseOf(`for (const api of ['spawn', 'fork']) {
    for (const scen of ['one', 'pair']) for (const moment of api === 'fork' ? ['end-t2'] : ['end-imm2', 'end-imm4', 'end-t2'])
      console.log(api + ' ' + scen + ' ' + moment + ' read => ' + (await afterEnd(api, scen, moment)));
    console.log(api + ' helper turns15 order => ' + (await ownEnd(api)));
  }`);
}

/** Kind 4 for `fork` after 2 or 4 `setImmediate`: out of the gate, `../facets-races/`. */
export function forkAfterImmediatesCase() {
  return caseOf(`for (const scen of ['one', 'pair']) for (const moment of ['end-imm2', 'end-imm4'])
    console.log('fork ' + scen + ' ' + moment + ' read => ' + (await afterEnd('fork', scen, moment)));`);
}

/**
 * The list is closed: rifty's public members of `ChildProcess` no row judges; every event a child emits
 * from `spawn` through `kill()` to `'close'` (taken on the emitter's prototype: rifty's own go past a
 * replaced `child.emit`); the loop a killed
 * child holds (`holder.js`); the child in `ps` before its death and after `'close'`.
 */
export function membersCase() {
  return caseOf(`const known = ${JSON.stringify(Object.keys(MEMBERS))}; const seen = new Set(); const { ChildProcess } = require('node:child_process'); const proto = require('node:events').prototype; const { emit } = proto;
  proto.emit = function (e) { if (this instanceof ChildProcess && e !== 'newListener' && e !== 'removeListener' && e !== 'internalMessage') seen.add(String(e)); return Reflect.apply(emit, this, arguments); };
  for (const api of ['spawn', 'fork']) { const c = await start(api, 'kid.js');
    const names = new Set(); for (const o of [c, Object.getPrototypeOf(c)]) for (const k of Reflect.ownKeys(o)) if (!String(k).startsWith('_') && !(typeof k === 'symbol' && k !== Symbol.dispose)) names.add(String(k));
    console.log('members ' + api + ' not in the table => ' + [...names].filter((n) => !known.includes(n)).join(',')); const closed = new Promise((r) => c.on('close', r)); c.kill(); await closed; }
  proto.emit = emit; console.log('members events => ' + [...seen].sort().join(','));
  for (const m of ['hold', 'unref']) { const h = spawn('node', ['holder.js', m]); let o = ''; h.stdout.on('data', (d) => (o += d)); await new Promise((r) => h.on('close', r)); console.log('members loop ' + m + ' => ' + o); }
  for (const m of ['before', 'after']) { const k = await start('spawn', 'kid.js'); if (m === 'after') { const e = new Promise((r) => k.on('close', r)); k.kill(); await e; } const ps = spawn('ps', ['-A', '-o', 'pid,ppid', '--no-headers']); let o = ''; ps.stdout.on('data', (d) => (o += d)); await new Promise((r) => ps.on('close', r)); console.log('members ps ' + m + ' => ' + o.split('\\n').some((l) => l.trim().startsWith(k.pid + ' '))); if (m === 'before') { const e = new Promise((r) => k.on('close', r)); k.kill(); await e; } }`);
}
