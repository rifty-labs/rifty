// A19: `git stash` of an edited `f`; another writer saves `f` (or puts a directory with a file there) after the stash
// is recorded and before the worktree is reset. rifty: the write is run from the Memory VFS write of
// `.git/logs/refs/stash`. Host git: from a `reference-transaction` hook on `committed` of `refs/stash`.
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { J, pair } from './h.mts';

const enc = (s: string) => new TextEncoder().encode(s);
type R = Awaited<ReturnType<typeof pair>>;
const acts: [string, ((r: R) => void) | null, string | null][] = [
  ['control: no writer', null, null],
  [
    'save "edit 2" over f',
    (r) => r.disk.writeFileSync('/r/f', enc('edit 2\n')),
    'printf "edit 2\\n" > "$W/f"',
  ],
  [
    'f replaced by a directory with f/notes',
    (r) => {
      r.disk.rmSync('/r/f');
      r.disk.mkdirSync('/r/f', {});
      r.disk.writeFileSync('/r/f/notes', enc('my notes\n'));
    },
    'rm "$W/f"; mkdir "$W/f"; printf "my notes\\n" > "$W/f/notes"',
  ],
  [
    'save the clean file `clean`',
    (r) => r.disk.writeFileSync('/r/clean', enc('clean edit\n')),
    'printf "clean edit\\n" > "$W/clean"',
  ],
];
for (const [name, act, sh] of acts) {
  const r = await pair('a19');
  r.write('f', 'base\n');
  r.write('clean', 'clean base\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write('f', 'edit 1\n');

  // rifty
  let proto = Object.getPrototypeOf(r.disk);
  while (proto && !Object.hasOwn(proto, 'writeFileSync')) proto = Object.getPrototypeOf(proto);
  const orig = proto.writeFileSync;
  let fired = false;
  proto.writeFileSync = function (path: string, ...rest: unknown[]) {
    const out = orig.call(this, path, ...rest);
    if (act && !fired && String(path).endsWith('/logs/refs/stash')) {
      fired = true;
      act(r);
    }
    return out;
  };
  const x = await r.rifty(['stash']);
  proto.writeFileSync = orig;

  // host git
  const hook = join(r.cwd, '.git/hooks/reference-transaction');
  const mark = join(r.home, 'fired');
  if (sh) {
    writeFileSync(
      hook,
      `#!/bin/sh\nW=${J(r.cwd)}\nif [ "$1" = committed ] && grep -q refs/stash; then ${sh}; echo 1 > ${J(mark)}; fi\n`,
    );
    chmodSync(hook, 0o755);
  }
  const g = r.oracle(['stash']);

  const gShow = r.oracle(['show', 'stash:f']);
  const xShow = await r.rifty(['show', 'stash:f']);
  const hostDisk = (p: string) => {
    const at = join(r.cwd, p);
    if (!existsSync(at)) return '<absent>';
    return statSync(at).isDirectory() ? '<dir>' : readFileSync(at, 'utf8');
  };
  console.log(`\n== ${name}`);
  console.log(` git   stash ${g.status} writer ran ${existsSync(mark)}`);
  console.log(
    `   disk f ${J(hostDisk('f'))} f/notes ${J(hostDisk('f/notes'))} clean ${J(hostDisk('clean'))}`,
  );
  console.log(`   stash:f ${J(gShow.stdout || gShow.stderr.trim())}`);
  const xf = r.files();
  console.log(` rifty stash ${x.status} ${J(x.stderr.trim())} writer ran ${fired}`);
  console.log(
    `   disk f ${J(xf.f ?? xf['f/'] ?? '<absent>')} f/notes ${J(xf['f/notes'] ?? '<absent>')} clean ${J(xf.clean)}`,
  );
  console.log(`   stash:f ${J(xShow.stdout || xShow.stderr.trim())}`);
}
