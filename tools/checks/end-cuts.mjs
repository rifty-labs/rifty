/**
 * What the end of a program of the no-COI realm cuts goes through one question, `endTakes`
 * (`packages/io/src/util/async-owner.ts`, ADR-0748): a command's work goes, the page's stays, nobody's goes and is
 * noted. A place that decides by itself loses the page's work in silence. So both ways to it are closed here:
 *
 * - STATE: who reads that a process is ending. Through a function that asks (`isActiveProcessExiting`,
 *   `processEndTakes`, `activeEndTakes`, `tickRefused`, `loopStopped`) it is free; each read of the bare state is
 *   listed with its reason.
 * - STEPS: what the end sequence itself calls. Each step is listed with the file where it asks, which must call
 *   `endTakes`, or with the reason it cuts no work.
 *
 * - ASKS: how often each file asks: a question that goes missing fails too.
 *
 * A new reader or a new step fails until it asks or is listed.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './deferrals.mjs';

const ROOTS = ['io', 'kernel', 'net', 'runtime-js', 'workbench'].map(
  (name) => `packages/${name}/src`,
);
const BARE_STATE =
  /(?<!declare )\b_exiting\b(?!\?:)|(?<!function )\b(?:isNodeProcessExiting|readNodeProcessTerminal|endByUncaughtError)\(|\.(?:exiting|nodeExiting)\b/g;

const R = 'packages/runtime-js/src/';
const W = 'packages/workbench/src/workers/';
/** File → bare reads, and why none of them cuts work of the realm's program unasked. */
export const STATE = [
  ['packages/io/src/deferral.ts', 1, '`tickRefused`: asks (`ticksEnd`)'],
  [
    `${R}builtins/child_process-owner.ts`,
    2,
    '`ended`: asks with the frame the child was started in; whether a throw is the exit signal',
  ],
  [
    `${R}builtins/next-tick.ts`,
    3,
    'the queue, its drain and what a fatal tick leaves in it: ask (`tickEnds`)',
  ],
  [`${R}builtins/node-callback.ts`, 1, 'a throw of one callback, told once; it holds no queue'],
  [
    `${R}builtins/node-assert/node-assert.ts`,
    2,
    "Node's own `assert` text reads `process._exiting`; it cuts nothing",
  ],
  [
    `${R}builtins/process-lifecycle-events.ts`,
    8,
    'the state itself, its accessor, and the functions that ask; `exit()` and the fatal path read whether they began',
  ],
  [`${R}builtins/process.ts`, 1, 'an IPC frame: a process with a parent, never the no-COI realm’s'],
  [
    `${R}internal/event-loop-keepalive.ts`,
    2,
    'the drain of the command that ends settles with its terminal',
  ],
  [
    `${R}internal/realm-error-traps.ts`,
    3,
    'whether an error is the exit signal of this very end; an error told to the process',
  ],
  [`${W}no-coi-net.ts`, 1, 'a resident bin’s output: its process takes the page in (`adoptPage`)'],
  [
    `${W}no-coi-project-command.ts`,
    1,
    'a signal to the command, which an ending one does not hear',
  ],
];

const N = 'packages/net/src/';
/** The end sequence: function → what it calls. `asks`: the file that asks for what it cuts; `why`: it cuts no work. */
export const STEPS = [
  {
    file: `${W}no-coi-invocation-scope.ts`,
    of: 'const clearWork = (): void => {',
    calls: {
      dropSubmittedIo: { asks: `${R}builtins/fs-io-submitted.ts` },
      closeHeldPorts: { asks: `${R}internal/message-port-ref.ts` },
      clearTimersSince: { asks: `${R}builtins/timers.ts` },
      closeSockets: { why: 'UDP: none in a browser realm (`dgram.Socket.bind` is a declared gap)' },
    },
  },
  {
    file: `${W}no-coi-invocation-scope.ts`,
    of: '    end() {',
    calls: {
      endEnvironment: { why: 'environment variables and options of the command' },
      retire: { why: 'listeners on the shared `process` and its streams, the page’s too: B13' },
      dropTrapListeners: { why: 'listeners of the realm’s error events, the page’s too: B13' },
      killChildren: { asks: `${W}no-coi-invocation-scope.ts` },
      clearWork: { asks: `${W}no-coi-invocation-scope.ts` },
    },
  },
  {
    file: `${N}builtins.ts`,
    of: '): boolean {\n  endSockets();',
    calls: {
      endSockets: { asks: `${N}builtins.ts` },
      dropClaims: { asks: `${N}builtins.ts` },
      'before.has': { why: 'what the realm had before the command' },
      takes: { asks: `${N}builtins.ts` },
      releasePort: { asks: `${N}builtins.ts` },
      unregisterPort: { asks: `${N}builtins.ts` },
    },
  },
  {
    file: `${W}no-coi-project-command.ts`,
    of: '} finally {\n      endHttp?.();',
    calls: {
      endHttp: { asks: `${R}internal/command-http.ts` },
      'signal.removeEventListener': { why: 'the command’s Stop' },
      leaveForeground: { why: 'the terminal’s foreground' },
      'invocation.end': { asks: `${W}no-coi-invocation-scope.ts` },
      'net.end': { asks: `${N}builtins.ts` },
      restoreConsole: { why: 'the console is the command’s while it runs' },
      setDefaultProcessOutputSink: { why: 'its output' },
      resetNodeProcessExit: { why: 'its exit state' },
      setProcessCwd: { why: 'its directory' },
      guestDied: { why: 'the Worker goes' },
      'net.die': { why: 'the Worker goes' },
      'hooks.cancelTwins': { why: 'rifty’s own downloads for the command' },
    },
  },
  {
    file: `${W}no-coi-program-core.ts`,
    of: '} finally {\n    try {\n      if (invocation) {',
    calls: {
      'invocation.clearWork': { asks: `${W}no-coi-invocation-scope.ts` },
      hostSetTimeout: { why: 'a turn between the two' },
      'invocation.end': { asks: `${W}no-coi-invocation-scope.ts` },
      cancelTwins: { why: 'rifty’s own downloads for the bin' },
      restoreIdentity: { why: 'the properties of `process` and the globals' },
      'own.end': { asks: `${N}builtins.ts` },
      settled: { why: 'tells the owner whether the Worker stays' },
      resetNodeProcessExit: { why: 'its exit state' },
    },
  },
];

/** File → its questions. Of the page's work each keeps something a command's end took before (ADR-0748). */
export const ASKS = [
  [
    `${N}builtins.ts`,
    2,
    'servers and claims on a port; sockets open beside the program: pipes, exchanges with other realms (`endOf`)',
  ],
  [`${N}path-socket.ts`, 1, 'servers at a path'],
  [`${R}builtins/child_process-owner.ts`, 1, 'events of a child'],
  [
    `${R}builtins/fs-io-submitted.ts`,
    2,
    'pool requests: the join at the end, and what came after it',
  ],
  [`${R}builtins/next-tick.ts`, 1, 'ticks'],
  [
    `${R}builtins/process-lifecycle-events.ts`,
    2,
    '`activeEndTakes`, `processEndTakes`: whoever reads the state by them',
  ],
  [`${R}builtins/timers.ts`, 1, 'armed timers'],
  [`${R}internal/command-http.ts`, 1, 'outward requests of an npm command'],
  [`${R}internal/message-port-ref.ts`, 1, 'message ports'],
  [`${W}no-coi-invocation-scope.ts`, 1, 'children'],
];

/** The block that opens with the last `{` of `from`, its braces balanced. */
export function blockOf(source, from) {
  const at = source.indexOf(from);
  if (at < 0) return undefined;
  const open = from.includes('{') ? at + from.indexOf('{', from.startsWith('}') ? 1 : 0) : -1;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  return undefined;
}

const WORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'await',
  'function',
  'new',
]);
/** `a.b?.c(` → `b.c`: a call by its last two names, `this` and `ctx` aside. */
export function callsIn(block) {
  const names = new Set();
  for (const [, chain] of stripComments(block).matchAll(
    /(?<![\w$.])((?:[\w$]+\??\.)*[\w$]+)(?:\?\.)?\(/g,
  )) {
    const parts = chain.replaceAll('?', '').split('.');
    const name = parts.slice(-2).join('.');
    if (!WORDS.has(name) && name !== 'Promise') names.add(name);
  }
  return names;
}

export function bareReads(source) {
  return (stripComments(source).match(BARE_STATE) ?? []).length;
}

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'generated') yield* sources(path);
    } else if (/\.ts$/.test(entry.name) && !/\.(?:test|bench|d)\.ts$/.test(entry.name)) yield path;
  }
}

export function checkState(counts, listed = STATE) {
  const problems = [];
  const want = new Map(listed.map(([file, count]) => [file, count]));
  for (const file of new Set([...counts.keys(), ...want.keys()])) {
    const have = counts.get(file) ?? 0;
    if (have !== (want.get(file) ?? 0))
      problems.push(
        `${file}: ${have} bare read(s) of a process's end, ${want.get(file) ?? 0} listed — ask \`endTakes\` (isActiveProcessExiting, processEndTakes), or list it with its reason in tools/checks/end-cuts.mjs`,
      );
  }
  return problems;
}

export function checkAsks(read, listed = ASKS) {
  const problems = [];
  for (const [file, count, what] of listed) {
    const have = (stripComments(read(file) ?? '').match(/(?<!function )\bendTakes\(/g) ?? [])
      .length;
    if (have !== count)
      problems.push(
        `${file}: asks \`endTakes\` ${have} time(s), ${count} listed (${what}) — the page's would go with a command, or list the new question`,
      );
  }
  return problems;
}

export function checkSteps(read, steps = STEPS, asking = ASKS) {
  const problems = [];
  for (const { file, of, calls } of steps) {
    const block = blockOf(read(file) ?? '', of);
    if (block === undefined) {
      problems.push(`${file}: no \`${of.split('\n')[0].trim()}\` — name the end sequence again`);
      continue;
    }
    const found = callsIn(block);
    for (const name of found)
      if (!(name in calls))
        problems.push(
          `${file}: a command's end calls \`${name}\`, no step of tools/checks/end-cuts.mjs — say where it asks \`endTakes\`, or why it cuts no work`,
        );
    for (const [name, { asks }] of Object.entries(calls)) {
      if (!found.has(name)) problems.push(`${file}: step \`${name}\` is listed but not called`);
      if (asks !== undefined && !asking.some(([asked]) => asked === asks))
        problems.push(
          `${asks}: \`${name}\` of a command's end cuts there; list its question in ASKS`,
        );
    }
  }
  return problems;
}

export function scanState(repo) {
  const counts = new Map();
  for (const root of ROOTS)
    for (const path of sources(join(repo, root))) {
      const count = bareReads(readFileSync(path, 'utf8'));
      if (count > 0) counts.set(relative(repo, path).replaceAll('\\', '/'), count);
    }
  return counts;
}

export const reader = (repo) => (file) =>
  existsSync(join(repo, file)) ? readFileSync(join(repo, file), 'utf8') : undefined;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const read = reader(repo);
  const problems = [...checkState(scanState(repo)), ...checkAsks(read), ...checkSteps(read)];
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('end-cuts: OK');
}
