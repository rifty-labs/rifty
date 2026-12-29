import { existsSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { type Repo, pair } from './_git-pair.ts';

/** Import a real conflict beside one clean merge and two local files. */
export async function started(verb = 'merge', resolved = false) {
  const repo = await pair();
  const { oracle, write, takeOver } = repo;
  const run = (...args: string[]) =>
    expect(oracle(...args), args.join(' ')).toMatchObject({ status: 0 });
  run('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('b', 'clean\n');
  run('commit', '-am', 'side');
  run('checkout', 'main');
  write('a', 'ours\n');
  run('commit', '-am', 'ours');
  run('branch', 'same');
  write('c', 'local\n');
  write('untracked', 'keep\n');
  expect(oracle(verb, 'side').status).toBe(1);
  if (resolved) {
    write('a', 'resolved\n');
    run('add', 'a');
  }
  takeOver();
  return repo;
}

const metadata = [
  'HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'MERGE_MSG',
  'MERGE_MODE',
  'AUTO_MERGE',
  'ORIG_HEAD',
  'FETCH_HEAD',
];

export function checkOperation({ cwd, disk, files, hostFiles }: Repo) {
  for (const name of metadata) {
    const host = `${cwd}/.git/${name}`;
    const guest = `/r/.git/${name}`;
    expect(disk.existsSync(guest), name).toBe(existsSync(host));
    if (existsSync(host))
      expect(Buffer.from(disk.readFileBytesSync(guest)), name).toEqual(readFileSync(host));
  }
  expect(files()).toEqual(hostFiles());
}
