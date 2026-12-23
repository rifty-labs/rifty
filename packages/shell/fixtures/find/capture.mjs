// Records GNU find over the argument lists below: exit status, stdout, stderr and the paths it removed.
// find prints in directory order, so stdout (by line or NUL, a `+` run's by word) and stderr are sorted. `find`'s programs are GNU's (`BIN`: a directory with echo, rm,
// true, false; not as root). On Linux: `BIN=… node capture.mjs > linux.json`, then `biome format`.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const FIND = process.env.FIND ?? '/usr/bin/find';
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** path → [text, age in ms, mode]. */
const files = {
  extra: ['', 0],
  'd/a.ts': ['import x\n', 90 * MINUTE],
  'd/b.js': ['x'.repeat(1500), 1.5 * DAY, 0o755],
  'd/B.JS': ['', 2.5 * DAY],
  'd/big': ['y'.repeat(3000), 8.5 * DAY, 0o655],
  'd/s/c.ts': ['z', 4.5 * MINUTE, 0o744],
  'd/s/t/[x]': ['q', 10.5 * DAY],
  'd/s/t/é.ts': ['q', 2.5 * MINUTE],
  'd/node_modules/m/i.js': ['m', 100.5 * DAY],
  'd/.git/config': ['g', 60.5 * MINUTE],
  'd/w x': ['sp', 30.5 * MINUTE],
};
/** path → age in ms, set last. On ext4: a directory's size is 4096. */
const directories = {
  'd/void': 0,
  'd/s': 20.5 * DAY,
  'd/node_modules': 100.5 * DAY,
  'd/node_modules/m': 100.5 * DAY,
};
const links = { 'd/l': 'a.ts', 'd/ld': 's', 'd/dang': 'nope' };

const words = (text) =>
  text
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/ +/));
const rows = [
  [],
  ['-name', '*.ts'],
  ['d', '-name', 'w x'],
  ['d', '-name', 'w x', '-exec', 'echo', 'at {}', '{}{}', ';'],
  ...['', '/'].map((name) => ['d', '-name', name]),
  // Start paths and depth.
  ...words(`
    d
    d/
    ./d -name *.ts
    d/. -maxdepth 1
    ./ -maxdepth 1
    d extra
    nope d/s
    d/l
    d/ld
    d/ld/
    extra/
    extra/x
    d , -type d
    -P d -type d
    -P -- d -type d
    -- d -type d
    d -maxdepth 0
    d -maxdepth 1
    d -type f -maxdepth 2
    d -maxdepth 1 -maxdepth 2 -type d
    d -mindepth 2 -type d
    d -mindepth 1 -maxdepth 1 -type d
    d -mindepth 3 -maxdepth 1
    d -name s -o -maxdepth 1
    d/s/.. -maxdepth 1
    d/ld/.. -maxdepth 1
    d/s/../../extra
    d ! -maxdepth 1
  `),
  // Tests.
  ...words(`
    d -type f
    d -type d
    d -type l
    d -type f,l
    d -type b,c,p,s
    d -name *.ts
    d -name d
    d/ -name d
    d -name s/c.ts
    d -name [ab]*
    d -name [!ab]*
    d -name \\[x]
    d -name ?.ts
    d -name .*
    d -name *[[:upper:]]
    d -name [![:nope:]]*
    d -name [a[:nope:]]*
    d -name ??.ts
    d -name *[![:alnum:].]*
    d -name [[:alpha:]][[:alpha:]].ts
    d -name [!é]*.ts
    d -name [!é][!é].ts
    d -path *[^a-zA-Z/.]*
    d -name [[:nope:]a]*
    d -path d/s/
    ./d -path ./d/s/ -prune -o -name c.ts -print
    d -ipath D/S/
    d -not -wholename d/s/ -name big
    d/ -path d/
    d extra -path extra/
    d -path / -bogus
    d -iname *.js
    d -iname b.JS
    d -iname [A-B]*
    d -iname [[:upper:]]*
    d -path */s/*
    d -path d/s
    d -path ./d/s
    ./d -path ./d/s*
    d -path *s*c*
    d -wholename */node_modules/*
    d -ipath */B.*
    d -empty
    d -type f -empty
    d -type d -empty
    d -executable -type f
    d -type f -newer d/a.ts
    d -type f -newer d/l
    d ! -newer d/big -type f
    d -newer extra/
    d -newer d/a.ts/.
    d -newer d/ld/ -type f
    d -size 0
    d -size -1k
    d -size 4k
    d -size +7
    d -size +8 -type d
    d -type d -mtime 0
    d -depth -mtime +7
    d -type d -mtime +0
    d -type d -mmin -5
    d -true
    d -false
  `),
  ...'0|1|+0|+1|-1|-2|3|+5b|+1k|-1k|2k|-3k|1500c|-10c|+100c|+1M|-1M|1M|1w|+0G|++1|007'
    .split('|')
    .concat([' 1', '+ 1'])
    .map((size) => ['d', '-type', 'f', '-size', size]),
  ...'0|1|2|+0|+1|+7|-1|-3|-0|8|+8.4|-.1|1.5|--1|1e1'
    .split('|')
    .map((days) => ['d', '-type', 'f', '-mtime', days]),
  ...'3|5|-3|-5|+3|-60|+60|-100|+100|31|.5|+2.4'
    .split('|')
    .map((minutes) => ['d', '-type', 'f', '-mmin', minutes]),
  // Operators.
  ...words(`
    d -name *.ts -o -name *.js
    d -name *.ts -or -name *.js -type f
    d -type f -name *.ts -o -type d -name s -print
    d ( -name *.ts -o -name *.js ) -type f
    d ( -name *.ts -o -name *.js ) -size +1 -print
    d ! -name *.ts
    d -not -name *.ts -not -type d
    d ! ( -type d -o -type l )
    d ! ! -name a.ts
    d -type f -a -name *.ts -and -path */s/*
    d -not -path */node_modules/* -not -path */.git/* -type f
    d -name s , -name big
    d ( -name s , -name big ) -print
    d -name a.ts -print , -name big -print
    d -false -o -name big
    d -true -o -name big
    d -name big -o -name s -a -type f
  `),
  // Actions.
  ...words(`
    d -print
    d -print -print -name big
    d -name big -print -o -name s -print
    d -print0
    d -type f -print0
    d -name s -prune
    d -name node_modules -prune -o -type f -print
    d -name node_modules -prune -o -type f
    d ( -name node_modules -o -name .git ) -prune -o -type f -print
    d -path */s -prune -o -name *.ts -print
    d -type d -name .* -prune -o -print
    d -prune -o -print
    d -maxdepth 1 -type d ! -name d -prune
    d -depth -name s -prune -o -type f -print
    d -name big -print -quit
    d -name big -quit
    d/s/t d -quit
    d/s extra -print -quit
    d/void extra -type d -o -quit
    d/void -quit -o -name void
    d -depth
    d -depth -type d
    extra -depth -mindepth 1
    d -name *.ts -exec echo {} ;
    d -type f -exec echo f {} x{}y ;
    d -name big -exec echo one ; -exec echo two {} ;
    d -type f -exec true ; -name *.ts -print
    d -type f -exec false ; -print
    d -type f ! -exec false ; -print
    d -name big -exec nosuch {} ;
    d -name big -exec nosuch {} ; -print
    d -name big -exec nosuch {} +
    d -name big -exec d/s {} ;
    d -name big -exec echo {} +
    d -type f -exec echo {} +
    d -name nope -exec echo {} +
    d -name *.ts -exec echo a {} + -o -name *.js -exec echo b {} +
    d -name big -exec false {} +
    d -name big -exec false {} + -print
    d -name big -exec echo {} + -quit
    d -name big -exec echo + ;
    d -name big -exec echo a {} b + c ;
    d -name big -exec echo -n {} ;
    d -name nope -exec {} +
    d/void -exec {} +
    d/void -exec {} ;
  `),
  // Removal.
  ...words(`
    d -name *.ts -delete
    d -name *.ts -print -delete
    d -type f -delete
    d -type d -empty -delete
    d -delete
    d/ -delete
    ./d -delete
    . -delete
    ./ -delete
    d/. -name . -delete
    d -name s -delete
    d -type d -delete
    d/l -delete
    d/ld -delete
    d/ld/ -name ld -delete
    d -mindepth 1 -delete
    d -maxdepth 1 -type f -delete
    d -name nope -delete
    d/s/.. -exec rm -rf d/s ; -print
    d/s/.. -delete
    d/s/t/../../../d -delete
    d -newer extra/ -delete
    d -mindepth 1 -type d -exec rm -f {}/c.ts ; ! -newer d/a.ts -print
    d -type f ! -name *[![:alnum:]_.-]* -delete
    d -size 0 -delete
    d/node_modules -mtime +7 -delete
    d -mindepth 1 -mtime +7 -delete
    d -mindepth 1 -depth -mtime -1 -exec rm -rf {} ;
    d -mindepth 1 -mmin -5 -delete
    d -depth -name s -prune -delete
    d -name a.ts -delete -name nope
    d -name node_modules -exec rm -rf {} +
    d/ld/.. -maxdepth 1 -name ld -delete , -name void -print
    d ( -name *.js -o -name *.ts ) -type f -delete
    d -type f -mtime +7 -delete -print
    d -type d -name node_modules -prune -exec rm -rf {} +
    d -path */node_modules/* -prune -o -type f -name *.js -exec rm {} +
    d -mindepth 1 -maxdepth 1 -not -name .git -exec rm -rf {} +
    d -mindepth 1 -maxdepth 1 -exec rm -rf {} ;
    d -type d -empty -print -delete
    d -name big -exec true {} ; -exec echo {} ;
    d -name big -delete -quit
    d -name node_modules -exec rm -rf {} ;
    d -name node_modules -prune -exec rm -rf {} ;
    d -name node_modules -exec rm -rf {} ; -prune
    d -depth -name node_modules -exec rm -rf {} ;
    d -type f -exec rm {} ;
    d -type f -exec rm -f {} ; -print
    d -type f -exec rm -f {} ; -prune
    d -type f -exec rm -f {} ; -size 0
    d -size 1 -type f -exec rm -f {} ; -size 1 -print
    d -type l -exec rm {} ; -empty
    d -type l -exec rm {} ; -executable
    d -name *.ts -exec rm {} +
  `),
  // The command line's mistakes: said before anything runs.
  ...words(`
    d -bogus
    d -print -bogus
    d -name
    d -name x -type
    d -size
    d -mtime
    d -newer
    d -maxdepth
    d -exec
    d -exec echo {}
    d -exec ;
    d -exec +
    d -exec echo +
    d -exec echo a +
    d -exec echo {} x +
    d -exec echo {} {} +
    d -exec echo x{} {} +
    d -exec echo x{} +
    d -exec echo {} + +
    d -exec echo {} + ;
    d -type x
    d -type fd
    d -type f,
    d -type f,x
    d -type ,f
    d -type F
    d -size x
    d -size 1x
    d -size 1T
    d -size 1kb
    d -size xk
    d -size 1.5k
    d -size -
    d -size --1
    d -size 18446744073709551616
    d -mtime x
    d -mtime 1x
    d -mtime +
    d -mmin 1,5
    d -mmin -1e999
    d -mtime +1e400
    d -maxdepth x
    d -maxdepth -1
    d -maxdepth +1
    d -maxdepth 1.5
    d -mindepth x
    d -maxdepth 2147483648
    d -newer nope
    d -newer extra/x
    d -name a.ts extra
    d -name a.ts nope
    d -print extra
    d -name x -o extra
    d -exec echo ; extra
    d ( extra )
    d -name x -
    d -name *.ts d/a.ts
    d (
    d ( )
    d -name x ( )
    d ( -name x
    d ( -print
    d ( ( -name x )
    d -name x )
    d -print )
    d ( -name x ) )
    d -name x -o
    d -print -o
    d -name x -a
    d -name x ,
    d -o -name x
    d -name x -o -o -name y
    d -name x -a -o -name y
    d -name x , , -name y
    d ( -name x -o )
    d ( -o )
    d !
    d -not
    d ( ! )
    d ! -o -name x
    d ) -name big
    d - -name big
    d -name s -prune -o -name big -delete
    d -name s -prune ) -delete
    d -P
    ! -name d -maxdepth 1
    ( -name d )
  `),
  ['', '-name', 'x'],
  ['d', '-size', ''],
  ...[
    '',
    'f,f',
    'f,d,f',
    'f,fd',
    'f,f,',
    'f,',
    ',',
    ',f',
    'f,,d',
    'fd',
    'x',
    'f,x',
    'F',
    'f d',
  ].map((kinds) => ['d', '-type', kinds]),
  ['d', '-type', 'f,f', '-delete'],
  ['d', '-type', 'd,f,l,p,s,b,c'],
  ['d', '-type'],
  ['d', '-mtime', ''],
  ['d', '-maxdepth', ''],
  ['d', '-newer', ''],
  ['d', '-name', 'a.ts', ''],
  ['d', '-exec', '', ';'],
];

const top = fs.mkdtempSync(join(tmpdir(), 'find-'));
const at = (name) => join(top, name);
const env = { LC_ALL: 'C.UTF-8', PATH: process.env.BIN };
const run = (argv) => {
  const r = spawnSync(FIND, argv, { cwd: top, env, argv0: 'find', encoding: 'utf8', input: '' });
  if (r.error) throw r.error;
  return r;
};
const plant = () => {
  for (const name of fs.readdirSync(top)) fs.rmSync(at(name), { recursive: true });
  const now = Date.now();
  for (const [name, [text, age, mode]] of Object.entries(files)) {
    fs.mkdirSync(dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    fs.chmodSync(at(name), mode ?? 0o644);
    fs.utimesSync(at(name), (now - age) / 1000, (now - age) / 1000);
  }
  for (const name of Object.keys(directories)) fs.mkdirSync(at(name), { recursive: true });
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, at(name));
  for (const [name, age] of Object.entries(directories))
    fs.utimesSync(at(name), (now - age) / 1000, (now - age) / 1000);
};
const paths = (dir = '') =>
  fs.readdirSync(at(dir), { withFileTypes: true }).flatMap((entry) => {
    const name = join(dir, entry.name);
    return entry.isDirectory() ? [name, ...paths(name)] : [name];
  });
const lines = (text) =>
  text
    .split(/(?<=[\n\0])/)
    .sort()
    .join('');
/** A `+` run prints its paths on one line. */
const listed = (text, args) =>
  args.at(-1) === '+' ? text.split(/[ \n]/).sort().join(' ') : lines(text);
try {
  const recorded = run(['--version']).stdout.split('\n')[0];
  if (!recorded.includes('GNU findutils')) throw new Error(recorded);
  const recordedRows = rows.map((args) => {
    plant();
    const before = paths();
    const r = run(args);
    const left = new Set(paths());
    const gone = before.filter((path) => !left.has(path)).sort();
    // C.UTF-8 quotes a name ‘so’; the message itself is what is compared.
    const stderr = r.stderr.replaceAll(/[‘’]/g, "'");
    const row = [args, r.status, listed(r.stdout, args), lines(stderr)];
    if (gone.length > 0) row.push(gone);
    return `    ${JSON.stringify(row)}`;
  });
  const tree = JSON.stringify({ files, directories, links }).slice(1, -1);
  process.stdout.write(
    `{\n  "recorded": ${JSON.stringify(recorded)},\n  ${tree},\n` +
      `  "rows": [\n${[...new Set(recordedRows)].join(',\n')}\n  ]\n}\n`,
  );
} finally {
  fs.rmSync(top, { recursive: true, force: true });
}
