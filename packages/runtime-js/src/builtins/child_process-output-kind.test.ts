import { Writable } from '@riftydev/io';
import { expect, it } from 'vitest';
import './index.ts';
import { OUTPUT_KINDS, type OutputKind } from './child_process-output-kind.ts';
import { type SpawnStdioEntry, resolveWorkerStdio } from './child_process-worker.ts';
import fs from './fs.ts';

// What each way to give a child its output is called: only 'pipe' takes B44's delivery (`spawnViaSameRealm`), any
// other kind `main`'s. A kind without a row here is red; so is one the browser sweep does not ask
// (`tests/browser-unit/same-realm-non-pipe-output.spec.ts`).
const sink = () =>
  new Writable({ write: (_chunk: unknown, _encoding: unknown, done: () => void) => done() });
const parent = { stdout: sink(), stderr: sink() };

it('names every way to give a child its output', async () => {
  const fd = fs.openSync('/output-kind.txt', 'w');
  const stream = fs.createWriteStream('/output-kind-stream.txt');
  await new Promise((opened) => stream.once('open', opened));
  const WAYS: Record<OutputKind, readonly SpawnStdioEntry[]> = {
    pipe: [undefined, null, 'pipe'],
    inherited: ['inherit', 1, 2],
    file: [fd, stream as unknown as SpawnStdioEntry],
    stream: [sink() as unknown as SpawnStdioEntry],
    ignore: ['ignore'],
  };
  expect(Object.keys(WAYS)).toEqual([...OUTPUT_KINDS]);
  for (const [kind, entries] of Object.entries(WAYS))
    for (const entry of entries) {
      const { outputs } = resolveWorkerStdio(['ignore', entry, entry], parent, false);
      expect([entry, outputs]).toEqual([entry, { stdout: kind, stderr: kind }]);
    }
  stream.destroy();
  fs.closeSync(fd);
});
