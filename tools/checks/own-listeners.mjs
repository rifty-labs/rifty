#!/usr/bin/env node
/**
 * Each `'message'` listener of rifty's own is added as `ownTarget(port).onmessage = …` or
 * `ownTarget(port).addEventListener('message', …)` (`packages/io/src/host-broadcast-channel.ts`). Without the mark
 * `turn-events.ts` takes it for a program's `EventTarget` listener, and what a signal handler or a
 * socket's `'data'` listener throws there waits for the ticks (Node: answered at once).
 *
 * A regex over single lines: another event's listener on an unmarked target is not seen.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOTS = ['io', 'net', 'kernel', 'runtime-js', 'vfs'].map((name) => `packages/${name}/src`);

/** File → its unmarked ones, and why. */
export const ALLOWED = [
  ['packages/kernel/src/hosted-worker.ts', 1, 'relays frames; runs no program code'],
  ['packages/kernel/src/kernel-hooks.ts', 1, 'the global scope, before a program is there'],
  ['packages/kernel/src/worker-entry.ts', 1, 'the global scope: the init message'],
  ['packages/net/src/cross-realm/page-ear.ts', 3, 'the page'],
  ['packages/net/src/cross-realm/preview-address-script.ts', 2, 'text of a page script'],
  ['packages/net/src/cross-realm/preview-socket-cookies.ts', 1, 'the host’s page'],
  ['packages/net/src/pipe.ts', 1, 'marked where it is opened, `pipe-tools.ts`'],
  ['packages/net/src/ws/browser-client-script.ts', 2, 'text of a page script'],
  [
    'packages/runtime-js/src/builtins/process.ts',
    1,
    '`parentPort`: Node has an `EventTarget` there',
  ],
  [
    'packages/runtime-js/src/builtins/timers.ts',
    1,
    'opens its own turn; its name is in program stacks',
  ],
  ['packages/runtime-js/src/host.ts', 1, 'the page'],
  [
    'packages/runtime-js/src/ipc/no-coi-child-transport.ts',
    2,
    'the global scope: the init message',
  ],
  ['packages/runtime-js/src/ipc/no-coi-child-worker.ts', 1, 'the global scope: the init message'],
  [
    'packages/runtime-js/src/runtime-worker-boot.ts',
    1,
    'the global scope: what the embedder sends, stdin too',
  ],
  ['packages/vfs/src/turns.ts', 1, 'below io; runs no program code'],
];

const LISTENER = /(?:\.addEventListener\(\s*['"]message['"]|\.onmessage = (?!null))/g;
const MARKED = /\bownTarget\([\w.#]+\)$/;

/** The unmarked ones in `source`. */
export function unmarked(source) {
  let count = 0;
  for (const line of source.split('\n')) {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) continue;
    for (const { index } of line.matchAll(LISTENER))
      if (!MARKED.test(line.slice(0, index))) count++;
  }
  return count;
}

export function check(counts, allowed = ALLOWED) {
  const listed = new Map(allowed.map(([file, count]) => [file, count]));
  const problems = [];
  for (const file of new Set([...counts.keys(), ...listed.keys()])) {
    const have = counts.get(file) ?? 0;
    const want = listed.get(file) ?? 0;
    if (have !== want)
      problems.push(
        `${file}: ${have} unmarked 'message' listener(s), ${want} listed — add it as ownTarget(port).onmessage = …, or list why it runs no program code`,
      );
  }
  return problems;
}

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'generated' && entry.name !== 'test-fixtures') yield* sources(path);
    } else if (/\.ts$/.test(entry.name) && !/\.(?:test|bench|d|test-helper)\.ts$/.test(entry.name))
      yield path;
  }
}

export function scan(repo) {
  const counts = new Map();
  for (const root of ROOTS)
    for (const path of sources(join(repo, root))) {
      const count = unmarked(readFileSync(path, 'utf8'));
      if (count > 0) counts.set(relative(repo, path).replaceAll('\\', '/'), count);
    }
  return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = check(scan(fileURLToPath(new URL('../..', import.meta.url))));
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  console.log(`own-listeners: ${problems.length === 0 ? 'OK' : 'FAIL'}`);
  process.exit(problems.length === 0 ? 0 : 1);
}
