/** The index `commit` writes beside `.git/index` lands in no file but its own. */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV } from './_host-git.ts';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const BESIDE = '/r/.git/index.rifty';
const VERBS = ['writeFileSync', 'rmSync', 'renameSync', 'mkdirSync'] as const;

/** `commit -am` while a link to `memo` appears at the beside name after its `nth` write to the store. */
async function plantedAfter(nth: number) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/r', { recursive: true });
  const shell = new Shell({ fileSystem: fs, env: ENV, cwd: '/r' });
  const made = await shell.run('git init -q && echo one >a && git add a && git commit -qm base');
  expect(made.exitCode, made.stderr).toBe(0);
  fs.writeFileSync('/r/memo', encode('draft\n'));
  fs.writeFileSync('/r/a', encode('two\n'));
  const before = (await shell.run('git rev-parse HEAD')).stdout;
  let writes = 0;
  let planted = false;
  const reals = VERBS.map((verb) => [verb, fs[verb]] as const);
  for (const [verb, real] of reals) {
    // After the call, a refused one too (an unlink of nothing): the writer comes between two awaits.
    fs[verb] = ((path: string, ...rest: never[]) => {
      try {
        (real as (path: string, ...rest: never[]) => void).call(fs, path, ...rest);
      } finally {
        if (!planted && path.startsWith('/r/.git/') && writes++ >= nth) {
          planted = true;
          if (!fs.readdirSync('/r/.git').some((d) => d.name === 'index.rifty'))
            fs.symlinkSync('../memo', BESIDE);
        }
      }
    }) as never;
  }
  const run = await shell.run('git commit -qam next');
  for (const [verb, real] of reals) fs[verb] = real as never;
  const after = await shell.run('git rev-parse HEAD; git status --short');
  return { planted, run, before, after: after.stdout, fs };
}

it('a link appearing at the beside name during commit -a is never written through [fault: concurrent-same-key]', async () => {
  let nth = 0;
  for (; ; nth++) {
    const { planted, run, before, after, fs } = await plantedAfter(nth);
    if (!planted) break;
    const at = `planted after write ${nth}`;
    expect(decode(fs.readFileBytesSync('/r/memo')), at).toBe('draft\n');
    expect(fs.lstatSync('/r/.git/index').isSymbolicLink, at).toBe(false);
    // Made, with the index of the commit; or refused before the branch moved, with nothing changed.
    if (run.exitCode === 0) {
      expect(after, at).toMatch(/^[0-9a-f]{40}\n\?\? memo\n$/);
      expect(after, at).not.toContain(before);
    } else expect(after, `${at}: ${run.stderr}`).toBe(`${before} M a\n?? memo\n`);
  }
  expect(nth).toBeGreaterThan(3);
});
