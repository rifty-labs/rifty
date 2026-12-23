/**
 * Log rotation under an open `WriteStream`: it writes the file it opened (ADR-0645), so the lines after the
 * rename go to the renamed file, those after the unlink to the unlinked one, and the file put at its path is
 * another. As Node: `fs.renameSync` + `fs.writeFileSync` + `fs.unlinkSync` under it give `'finish'`.
 */
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import fs from './fs.ts';

afterEach(() => resetSyncMirror());
const burst = () => new Promise((r) => setTimeout(r, 0));

it('a WriteStream goes on writing its file after a rename and after an unlink', async () => {
  setSyncMirror(new MemoryFsSync());
  const ws = fs.createWriteStream('/log.txt');
  const events: string[] = [];
  ws.on('error', (e: unknown) => {
    const { code, syscall } = e as NodeJS.ErrnoException;
    events.push(`error ${code} ${syscall}`);
  });
  ws.on('finish', () => {
    events.push('finish');
  });
  ws.write('one\n');
  await burst();
  fs.renameSync('/log.txt', '/log.1');
  fs.writeFileSync('/log.txt', 'NEW');
  ws.write('two\n');
  await burst();
  const read = (path: string) => fs.readFileSync(path, 'latin1');
  expect([read('/log.1'), read('/log.txt')]).toEqual(['one\ntwo\n', 'NEW']);
  const held = fs.openSync('/log.1', 'r');
  fs.unlinkSync('/log.1');
  await new Promise((r) => ws.on('close', r).end('three\n'));
  expect(events).toEqual(['finish']);
  expect([fs.readFileSync(held, 'latin1'), read('/log.txt'), fs.existsSync('/log.1')]).toEqual([
    'one\ntwo\nthree\n',
    'NEW',
    false,
  ]);
  fs.closeSync(held);
});
