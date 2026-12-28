// Linux, umask 022. Run here with node capture.mjs then format linux.json with Biome.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const program = '/usr/bin/gnuchmod';
const env = { LC_ALL: 'C' };
if (
  !spawnSync(program, ['--version'], { env, encoding: 'utf8' }).stdout.startsWith(
    'chmod (GNU coreutils) 9.7\n',
  )
)
  throw Error('need GNU coreutils 9.7');
const dirs = { d: '6755', tree: '755', 'tree/sub': '755' };
const files = {
  f: '644',
  x: '751',
  w: '666',
  '-dash': '600',
  'tree/sub/a': '644',
  'tree/b': '755',
};
const links = { file: 'f', dir: 'd', 'd/link': '../f', broken: 'missing', loop: 'loop' };
const commands = [
  '+x f',
  'u+x,go-w w',
  'a=r x',
  '=rw w',
  '+w f',
  'a+w f',
  'go=u x',
  'u=rw,g=u,o=g x',
  'g=u-w,o=g+x x',
  'a-x+X x',
  'a+X f x d',
  'a-x,u+X x d',
  'ug+s,o+t f',
  'o+s,u+t f',
  'u-s,g-s d',
  'o=g,g=u x x',
  'u=s,g=s,o=t d x',
  'u=rwX,g=u,o= d f x',
  'u=,g=,o= x',
  'a+r-w+x w',
  'a-s,-t d',
  '-v +s,+t f',
  'a=rwX tree/b tree/sub/a',
  '-v --reference=-dash x',
  'u+x,=555 f',
  '-w --reference=f x',
  '-vR --dereference 755 d',
  '-RH -h -v 755 dir',
  '-RP --dereference 755 d',
  '-Rv 700 dir/',
  '-vR 755 tree/sub',
  '--quiet -v 755 missing',
  '-vR 755 broken',
  '-v 755 file/..',
  '-v u+x,g+X file',
  '-v --reference=dir x',
  '-v 0 x',
  '-v -x,+w x',
  '-wx w',
  '-xq f',
  '-,u+x f',
  '-+x f',
  '-=r f',
  '-, f',
  '-w+g w',
  '--reference=loop f',
  '--reference=f/ x',
  '--reference= x',
  '-a f',
  '-v 700 -- --',
  'u+z f',
  'a= d x',
  '000 d',
  '0644 d',
  '00755 d',
  '=755 d',
  '0755 f',
  '4751 x',
  '0000000755 f',
  '7000 f',
  '+111 f',
  '-111 x',
  'u+ x',
  '-x x',
  '-rwx w',
  '-- -w w',
  '-w -x w',
  '-v -w w',
  '-v --reference=file d x',
  '--reference x f',
  '--reference=missing x',
  '-f --reference=broken f',
  '-v +x f x f missing file broken',
  '-cv u+x file file',
  '-vc u+x file file',
  '--changes g-w f w',
  '-f +x missing f',
  '--silent -v +x broken',
  '-v 755 f/ f/a loop',
  '-v 755 dir/',
  '-R a+X tree',
  '--recursive o-r tree',
  '-Rv 755 dir',
  '-Rv +x file broken d',
  '-vR -P 700 dir file',
  '-v -h 755 file f broken',
  '-v -h 755 loop f',
  '-Rv -h 755 loop broken',
  '-RPv 755 loop',
  '-v 755 -- -dash',
  '-v 755 dir/link',
  '-v 755 f f',
  '',
  '755',
  '-w',
  '--reference',
  '--reference=f',
  '999 f',
  'a=rrq f',
  'u+7 f',
  '777,go-w f',
  '10000 f',
  'u+, f',
  'xyz f',
  '--unknown f',
  '-z f',
  ['-v', '+x', '', 'not here', "can't"],
  ['', 'f'],
];
const rows = commands.map((command) => {
  const args = typeof command === 'string' ? command.split(' ').filter(Boolean) : command;
  const cwd = mkdtempSync(join(tmpdir(), 'chmod-'));
  try {
    for (const path of Object.keys(dirs)) mkdirSync(join(cwd, path));
    for (const path of Object.keys(files)) writeFileSync(join(cwd, path), '');
    const modes = { ...dirs, ...files };
    for (const [path, mode] of Object.entries(modes))
      chmodSync(join(cwd, path), Number.parseInt(mode, 8));
    for (const [path, target] of Object.entries(links)) symlinkSync(target, join(cwd, path));
    const { status, stdout, stderr } = spawnSync(
      '/bin/bash',
      ['-c', 'umask 022; exec -a chmod "$0" "$@"', program, ...args],
      { cwd, env, encoding: 'utf8' },
    );
    if (status === null) throw Error('chmod failed to run');
    const changed = {};
    for (const [path, initial] of Object.entries(modes)) {
      const actual = (lstatSync(join(cwd, path)).mode & 0o7777).toString(8);
      if (actual !== initial) changed[path] = actual;
    }
    return [args, status, stdout, stderr, changed];
  } finally {
    for (const path of Object.keys(dirs)) chmodSync(join(cwd, path), 0o755);
    rmSync(cwd, { recursive: true, force: true });
  }
});
writeFileSync('linux.json', JSON.stringify({ dirs, files, links, rows }));
