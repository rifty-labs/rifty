/**
 * A same-realm child's fds 1 and 2 (B08) where the parity runner cannot reach: its file changed
 * under it (`provenance-lie`), siblings resuming in each other's turns (lost continuation scope),
 * and a terminal its host program gives it. Parity `child_process/same-realm-stdio-fstat`.
 */
import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { withChildParent } from './child_process-worker.ts';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { closeSync, openSync, readFileSync, renameSync, writeFileSync } from './fs.ts';
import { NO_TERMINAL } from './node-entry-runtime-config.ts';
import { publicNodeProcess } from './process-public.ts';
import { PIPE, PROCESS_FDS, SOCKET, outputsOf } from './stdio-fd-source.ts';

afterEach(() => resetSyncMirror());

/** Says what fds 1 and 2 are at its start and once `/go-<name>` exists; writes `/said-<name>`. */
const LEAF = `
  const fs = require('fs');
  const [name, ...files] = process.argv.slice(2);
  const kind = (s) => ['isFile', 'isCharacterDevice', 'isSocket'].find((k) => s[k]()) + ' ' + s.mode.toString(8);
  const say = () => [1, 2].map((fd) => {
    try {
      const s = fs.fstatSync(fd);
      return kind(s) + (files.some((f) => fs.existsSync(f) && fs.statSync(f).ino === s.ino) ? ' own' : '');
    } catch (e) { return e.name; }
  }).join(' / ');
  const lines = [say()];
  const wait = () => fs.existsSync('/go-' + name) ? Promise.resolve() : new Promise((r) => setTimeout(r, 1)).then(wait);
  (async () => {
    await wait();
    lines.push(say());
    await fs.promises.readFile('/leaf.js');
    lines.push(say());
  })().finally(() => fs.writeFileSync('/said-' + name, lines.join('\\n')));
`;
const closed = (child: ReturnType<typeof spawn>) =>
  new Promise<unknown[]>((resolve) => child.on('close', (...status) => resolve(status)));
const said = (name: string) => String(readFileSync(`/said-${name}`, 'utf8')).split('\n');

it('a file renamed or replaced under a child is refused by name, never the stat of another file', async () => {
  writeFileSync('/leaf.js', LEAF);
  const fd = openSync('/log', 'w');
  const child = spawn('node', ['/leaf.js', 'a', '/log'], { stdio: ['ignore', fd, 'ignore'] });
  closeSync(fd);
  const ended = closed(child);
  await new Promise((r) => setTimeout(r, 5));
  renameSync('/log', '/old');
  writeFileSync('/log', 'another file');
  writeFileSync('/go-a', '');
  expect(await ended).toEqual([0, null]);
  const refused = 'NotImplementedError / isCharacterDevice 20666';
  expect(said('a')).toEqual(['isFile 100644 own / isCharacterDevice 20666', refused, refused]);
});

it('siblings resuming in turns of each other see their own outputs; the parent keeps its own', async () => {
  const parent = outputsOf(publicNodeProcess());
  const parentFds = (publicNodeProcess() as { [PROCESS_FDS]?: unknown })[PROCESS_FDS];
  writeFileSync('/leaf.js', LEAF);
  const fd = openSync('/f-b', 'w');
  const b = closed(spawn('node', ['/leaf.js', 'b', '/f-b'], { stdio: ['ignore', 'pipe', fd] }));
  const c = closed(spawn('node', ['/leaf.js', 'c'], { stdio: ['ignore', 'ignore', 'pipe'] }));
  await new Promise((r) => setTimeout(r, 5));
  writeFileSync('/go-c', '');
  writeFileSync('/go-b', '');
  expect(await Promise.all([b, c])).toEqual([
    [0, null],
    [0, null],
  ]);
  const own = ['isSocket 140777 / isFile 100644 own'];
  const nul = ['isCharacterDevice 20666 / isSocket 140777'];
  expect([said('b'), said('c')]).toEqual([
    [...own, ...own, ...own],
    [...nul, ...nul, ...nul],
  ]);
  expect(outputsOf(publicNodeProcess())).toEqual(parent);
  expect((publicNodeProcess() as { [PROCESS_FDS]?: unknown })[PROCESS_FDS]).toBe(parentFds);
});

it("a host program's terminal fd is a child's terminal, its other fd what that program says", async () => {
  writeFileSync('/leaf.js', LEAF);
  writeFileSync('/go-d', '');
  const terminal = {
    bootstrap: { ...NO_TERMINAL, stdoutIsTTY: true, outputs: [PIPE, SOCKET] as const },
  };
  const child = withChildParent(
    7,
    () => spawn('node', ['/leaf.js', 'd'], { stdio: ['ignore', 'inherit', 'inherit'] }),
    terminal,
  );
  expect(await closed(child)).toEqual([0, null]);
  const seen = 'isCharacterDevice 20600 / isSocket 140777';
  expect(said('d')).toEqual([seen, seen, seen]);
});
