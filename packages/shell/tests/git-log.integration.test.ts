/** `git log` beside the host's git: which commits, in which order, in which words. */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Repo, base, native, older, session } from './_host-git.ts';

/** Each commit has its own author, date and zone. */
let minute = 0;
function dated(r: Repo, ...args: string[]): Repo {
  const at = 1_700_000_000 + 60 * minute++;
  const run = native(r.dir, args, {
    GIT_AUTHOR_NAME: 'A U',
    GIT_AUTHOR_EMAIL: 'a@x',
    GIT_COMMITTER_NAME: 'C',
    GIT_COMMITTER_EMAIL: 'c@y',
    GIT_AUTHOR_DATE: `${at} ${['+0130', '-0800', '+0000'][minute % 3]}`,
    GIT_COMMITTER_DATE: `${at + 30} -0330`,
  });
  if (run.code !== 0) throw new Error(`git ${args.join(' ')}: ${run.err}`);
  return r;
}
const commit = (r: Repo, ...messages: string[]): Repo =>
  dated(r.git('add', '-A'), 'commit', '-q', ...messages.flatMap((text) => ['-m', text]));

beforeAll(() => {
  const r = new Repo(base).mkdir('.');
  r.git('init', '-q', '-b', 'main').write('a', '1\n').write('d/c', '1\n');
  commit(r, 'one', 'body\n\tx\ty\n more', 'last');
  commit(r.write('a', '2\n'), 'two\nlines  \nof it').git('tag', 'v1');
  r.git('checkout', '-qb', 'side');
  commit(r.write('s', '1\n'), 'side: Ünï (x) .. y.');
  commit(r.write('d/c', '2\n'), 'both');
  r.git('checkout', '-q', 'main');
  commit(r.write('a', '3\n'), 'three');
  commit(r.write('d/c', '2\n'), 'both here');
  dated(r, 'merge', '-q', '-m', 'Merge side', 'side');
  dated(r, 'tag', '-am', 'note', 'v2');
  dated(r, 'commit', '-q', '--allow-empty', '-m', 'empty');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD~1');
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  r.git('update-ref', 'refs/odd/one', 'v1');
  r.git('tag', 'blob', 'HEAD:a');
  r.git('checkout', '-qb', 'old', 'v1');
  commit(r.write('o', '1\n'), 'old');
  r.git('checkout', '-q', 'main');
  commit(r.write('b', '1\n'), 'last');
});

const log = (...args: string[]): string[] => ['log', ...args];
const s = (...args: string[]): string[] => ['log', '--format=%s', ...args];
const same = (r: Repo): Repo => r;
const SHORT = [
  log('--oneline', '-2'),
  log('--format=%h', '--abbrev', '-1'),
  log('--format=%h', '--abbrev=6', '-1'),
  log('--merges'),
  ['rev-parse', '--short', 'HEAD'],
  ['rev-parse', '--short=6', 'HEAD'],
];
/** So many objects in one pack; those of `base` are loose. */
const packed = (r: Repo, count: number): Repo => {
  const blobs = Array.from({ length: count }, (_, n) => `blob\ndata ${`${n}`.length}\n${n}\n`);
  writeFileSync(join(r.dir, '.git/IN'), blobs.join(''));
  const input = openSync(join(r.dir, '.git/IN'), 'r');
  const args = ['-c', 'fastimport.unpackLimit=1', 'fast-import', '--quiet'];
  const { status } = spawnSync('git', args, { cwd: r.dir, stdio: [input, 'ignore', 'ignore'] });
  closeSync(input);
  if (status !== 0) throw new Error('git fast-import');
  return r.rm('.git/IN');
};
/**
 * The index of a pack of so many objects (gitformat-pack, version 2), which is all git counts.
 * `fast-import` takes seconds for 65,536 on a busy machine.
 */
const counted = (r: Repo, count: number): Repo => {
  const names = 8 + 256 * 4;
  const index = Buffer.alloc(names + count * 28 + 40);
  index.writeUInt32BE(0xff744f63, 0);
  index.writeUInt32BE(2, 4);
  for (let n = 0; n < count; n++) {
    const name = Math.floor((n * 2 ** 32) / count);
    index.writeUInt32BE(name, names + n * 20);
    index.writeUInt32BE(n + 1, 8 + (name >>> 24) * 4);
  }
  const pack = join(r.mkdir('.git/objects/pack').dir, `.git/objects/pack/pack-${'0'.repeat(40)}`);
  writeFileSync(`${pack}.idx`, index);
  writeFileSync(`${pack}.pack`, '');
  return r;
};
const ROUTES = [
  'app/[slug]/page.tsx',
  'app/about/page.tsx',
  'app/[[...slug]]/page.tsx',
  'app/[...rest]/page.tsx',
  'app/[post-id]/page.tsx',
  'app/[id=int]/+page.ts',
  'app/(g)/[lang]/page.tsx',
  'app/[slug]/[id]/page.tsx',
  'src/pages/[name].astro',
];
const EVERY = [
  '%H|%h|%T|%t|%P|%p|%an|%aN|%ae|%aE|%al|%aL|%ad|%aD|%at|%ai|%aI|%as',
  '%cn|%cN|%ce|%cE|%cl|%cL|%cd|%cD|%ct|%ci|%cI|%cs|%cr|%ar',
  '%D|%d|%s|%f|%b|%B|%gd|%gs|%m|%n|%%|%x41|%x4|%q|%|%zz|%+d|%-d|% d|%+b|%-b|% s|100%',
].join('|');

const ROWS: Record<string, [setup: (r: Repo) => unknown, lines: string[][], cwd?: string]> = {
  'diff-filter selects commits and names before max-count': [
    (r) => {
      commit(r.write('memo', 'first\n').write('b', 'two\n'), 'added');
      commit(r.rm('memo'), 'removed');
      commit(r.write('memo', 'different\n'), 'back');
      commit(r.write('memo', 'new\n'), 'edited');
    },
    [
      log('--diff-filter=A', '--max-count=1', '--pretty=format:%h', '--', 'memo'),
      log('--diff-filter=AC', '--follow', '--max-count=1', '--pretty=format:%H:%p', 'memo'),
      s('--diff-filter', 'D', '--name-only', '--', 'memo'),
      s('--diff-filter=AM', '--name-status'),
      s('--diff-filter=m', '--name-status'),
      s('--diff-filter=d', '--diff-filter=a', '--name-only', '-z'),
      s('--diff-filter=M*', '--name-status'),
      s('--diff-filter=A', '--first-parent', '--name-status'),
      s('--diff-filter=A', '--merges'),
      s('--diff-filter=A', '--skip=1', '--max-count=2', '--name-status'),
      s('--diff-filter=A', '--max-count=2', '--name-only', 'v1..HEAD'),
      s('--diff-filter=A', '--first-parent', '--no-diff-merges'),
      s('--diff-filter=A', '--name-status', '--', 's'),
      s('--diff-filter=Aa', '--name-status'),
      s('--diff-filter=acdmrtuxb'),
      s('--diff-filter=M', '--stat'),
      s('--diff-filter=AM', '--oneline', '--name-status'),
      s('--follow=1', '--', 'a'),
      s('--diff-filter=Z'),
      s('--diff-filter'),
      s('--follow'),
      s('--follow', '--', 'a', 'b'),
      ['rev-parse', '--is-shallow-repository'],
    ],
  ],
  'a trailing slash matches a submodule in both log and diff': [
    (r) =>
      dated(
        r.git(
          'update-index',
          '--add',
          '--cacheinfo',
          `160000,${native(r.dir, ['rev-parse', 'HEAD']).out.trim()},sub`,
        ),
        'commit',
        '-qm',
        'submodule',
      ),
    [
      s('--diff-filter=A', '--name-only', '--', 'sub/'),
      ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', 'sub/'],
      s('--name-status', '--', 'sub/'),
    ],
  ],
  'a submodule that became a file, by its directory name': [
    (r) => {
      const link = `160000,${native(r.dir, ['rev-parse', 'HEAD']).out.trim()},sub`;
      dated(r.git('update-index', '--add', '--cacheinfo', link), 'commit', '-qm', 'submodule');
      commit(r.write('sub', 'text\n'), 'file');
    },
    [s('-1', '--name-status', '--', 'sub/'), ['diff', '--numstat', 'HEAD~1', 'HEAD', '--', 'sub/']],
  ],
  'diff-filter and empty files': [
    (r) => {
      commit(r.write('zero', ''), 'empty file');
      commit(r.move('zero', 'nothing'), 'move empty');
    },
    [
      s('--diff-filter=R', '--name-status'),
      s('--diff-filter=AD', '--no-rename-empty', '--name-status'),
      s('--follow', '--no-rename-empty', '--name-status', '--', 'nothing'),
    ],
  ],
  'diff-filter and follow across renames and copies': [
    (r) => {
      const text = 'a whole line\nanother whole line\nlast line\n';
      commit(r.write('old', text), 'create');
      commit(r.move('old', 'new').write('b', '2\n'), 'move');
      commit(r.move('new', 'later').write('later', `${text}more\n`), 'edit and move');
      commit(r.write('copy', `${text}more\n`), 'copy');
    },
    [
      ...['copy', 'later'].map((path) =>
        log('--diff-filter=AC', '--follow', '--max-count=1', '--pretty=format:%H:%p', path),
      ),
      s('--follow', '--name-status', '--', 'copy'),
      s('--follow', '--diff-filter=A', '--name-only', '--', 'later'),
      s('--diff-filter=R', '--name-status'),
      s('--diff-filter=R', '--name-only', '-z'),
      s('--diff-filter=A', '--name-status', '--', 'later'),
      s('--diff-filter=AD', '--name-status', '--no-renames'),
      s('--diff-filter=AD', '--name-status', '--', 'old', 'new'),
      s('--follow', '--diff-filter=A', '--', 's'),
    ],
  ],
  'the executable bit alone is a change, not a type': [
    (r) => {
      commit(r.write('run', 'one line\nanother line\n').write('same', 'x\n'), 'create');
      commit(r.chmod('run', 0o755), 'bit');
      commit(r.move('run', 'moved').chmod('moved', 0o644), 'move and bit');
      commit(r.rm('same').link('moved', 'same'), 'a link');
      r.chmod('moved', 0o755);
    },
    [
      ['commit', '-qam', 'bit here'],
      ...['M', 'T', 'MT', 'm', 'R'].map((class_) => s(`--diff-filter=${class_}`, '--name-status')),
      s('--diff-filter=M', '--numstat'),
      s('--diff-filter=M', '--stat', '-2'),
      s('--follow', '--name-status', '--', 'moved'),
      s('--follow', '--diff-filter=M', '--name-only', '--', 'moved'),
      s('--follow', '--diff-filter=T', '--', 'moved'),
      s('--follow', '--diff-filter=AC', '--max-count=1', '--', 'moved'),
      ['status', '--short'],
    ],
  ],
  'follow takes a file that went before one that stayed': [
    (r) => {
      const text = 'a whole line\nanother whole line\none more line\nlast line\n';
      commit(r.write('kept', text).write('d/named', text), 'both stay');
      commit(r.write('went', text).write('went-2', text.replace('last', 'other')), 'both go');
      commit(r.move('went', 'exact').move('went-2', 'close').write('close', `${text}x\n`), 'moved');
      commit(r.write('x/named', text), 'the same name');
      r.git('config', 'diff.renameLimit', '1');
    },
    ['exact', 'close', 'x/named'].flatMap((path) => [
      s('--follow', '--name-status', '--', path),
      s('--follow', '--diff-filter=AC', '--max-count=1', '--', path),
    ]),
  ],
  'follow keeps the name of a branch that is not merged': [
    (r) => {
      const text = 'a whole line\nanother whole line\nlast line\n';
      commit(r.write('kept', text), 'create');
      r.git('checkout', '-qb', 'early');
      commit(r.write('e', '1\n'), 'another file');
      r.git('checkout', '-q', 'main');
      commit(r.move('kept', 'new'), 'main renames');
      r.git('checkout', '-qb', 'open');
      commit(r.write('new', `${text}open\n`), 'open edits');
      r.git('checkout', '-q', 'main');
      dated(r, 'merge', '-q', '--no-ff', '-m', 'merge', 'early');
    },
    [
      s('--follow', '--name-status', '--all', '--', 'new'),
      s('--follow', '--diff-filter=M', 'main', 'open', '--', 'new'),
    ],
  ],
  'follow among equal files: the same name first, else by the place it took': [
    (r) => {
      const text = Array.from({ length: 20 }, (_, n) => `a line ${n}\n`).join('');
      for (const name of ['like/1', 'z/named']) r.write(name, text);
      commit(r, 'two alike');
      commit(r.write('q/named', text), 'the same name');
      for (const name of ['1', '2', '3']) r.write(`other/${name}`, `${name}\n`);
      for (const name of ['4', '5', '6', '7', '8']) r.write(`other/${name}`, `${text}x\n`);
      commit(r.rm('like').rm('z').rm('q'), 'five alike after three others');
      commit(r.write('zz', `${text}y\n`), 'edited copy');
    },
    [s('--follow', '--name-status', '--', 'q/named'), s('--follow', '--name-status', '--', 'zz')],
  ],
  'follow looks among the four files most like it, past the limit among the changed': [
    (r) => {
      const like = (count: number, name: string) =>
        Array.from({ length: 20 }, (_, n) => `line ${n} of ${n < count ? 'all' : name}\n`).join('');
      commit(r.write('went', like(12, 'went')).write('p', like(19, 'p')), 'two');
      commit(r.write('q', like(18, 'q')).write('r', like(17, 'r')), 'four');
      commit(r.rm('went').write('three', like(20, '')), 'one of four went');
      commit(r.write('went', like(12, 'went')).write('t', like(16, 't')).rm('three'), 'five');
      commit(r.rm('went').write('four', like(20, '')), 'one of five went');
      commit(r.write('went', like(12, 'went')).rm('four'), 'again');
      commit(r.rm('went').write('a', 'edited\n').write('limited', like(20, '')), 'an edit counts');
    },
    ['three', 'four']
      .flatMap((path) => [
        s('--follow', '--name-status', '--', path),
        s('--follow', '--diff-filter=AC', '--max-count=1', '--', path),
      ])
      .concat([
        ['-c', 'diff.renameLimit=1', ...s('--follow', '--name-status', '--', 'limited')],
        ['-c', 'diff.renameLimit=2', ...s('--follow', '--name-status', '--', 'limited')],
      ]),
  ],
  'a filter by class counts the lines of the files it lists': [
    (r) => {
      commit(r.rm('a').write('a/b', 'y\n'), 'a file, now a directory');
      commit(r.rm('a').write('a', 'z\n'), 'and back');
    },
    ['A', 'D'].flatMap((class_) =>
      ['--numstat', '--stat'].map((form) => s(`--diff-filter=${class_}`, '-2', form)),
    ),
  ],
  'one warning for all renames past the limit': [
    (r) => {
      commit(r.write('e1', 'a').write('e2', 'b'), 'start');
      commit(r.rm('e1').rm('e2').write('f1', 'c').write('f2', 'd'), 'next');
      commit(r.rm('f1').rm('f2').write('g1', 'e').write('g2', 'f').write('g3', 'g'), 'last');
      r.git('config', 'diff.renameLimit', '1');
    },
    [s('--diff-filter=R', '--name-status')],
  ],
  'a list of shallow commits that is none': [
    (r) => r.write('.git/shallow', 'bad\n'),
    [s(), s('--diff-filter=A')],
  ],
  'the whole of it': [same, [log(), log('--oneline'), log('--all', '--oneline', '--decorate')]],
  'the named styles': [
    same,
    ['oneline', 'short', 'medium', 'full', 'fuller', 'reference', 'raw', 'onel', 'ful', ''].flatMap(
      (style) => [log(`--pretty=${style}`, '-9'), log(`--format=${style}`, '-2', '--decorate')],
    ),
  ],
  'commits without a message': [
    (r) => {
      for (const text of ['', ' \n\nlead\tx \n\n', ''])
        r.git(
          'commit',
          '-q',
          '--allow-empty',
          '--allow-empty-message',
          '--cleanup=verbatim',
          '-m',
          text,
        );
    },
    ['oneline', 'short', 'medium', 'full', 'fuller', 'raw', '%s|%f|%b'].map((style) =>
      log(`--pretty=${style}`, '-4'),
    ),
  ],
  // GitHub ends no message with a newline, and keeps the CRs of what was typed there.
  'messages other tools stored': [
    (r) => {
      const store = (text: string | Buffer, ...config: string[]): void => {
        writeFileSync(join(r.dir, '.git/MSG'), text);
        r.git(
          ...[...config, 'commit', '-q', '--allow-empty'],
          ...['--cleanup=verbatim', '-F', '.git/MSG'],
        );
      };
      store('Merge pull request #1\n\ntitle');
      store('one line');
      store('typed\r\n\r\n* a\r\n* b\r\n\r\nCo-authored-by: x\r\n');
      store('two\r\nlines\r\n');
      store('\n\n  led\n by\n\nb\n\n\n');
      store('not\u00a0\n\f\nblank\u3000\n');
      const raw = (headers: string, encoding: BufferEncoding = 'latin1'): void => {
        const [tree, parent] = ['HEAD^{tree}', 'HEAD'].map((rev) =>
          native(r.dir, ['rev-parse', rev]).out.trim(),
        );
        const text = `tree ${tree}\nparent ${parent}\n${headers}\n\ncaf\u00e9\n\nb\u00e9\n`;
        writeFileSync(join(r.dir, '.git/MSG'), Buffer.from(text, encoding));
        const oid = native(r.dir, ['hash-object', '-t', 'commit', '-w', '.git/MSG']).out.trim();
        r.git('update-ref', 'HEAD', oid);
      };
      const who = 'author J\u00e9 <t@x> 1600000000 +0000\ncommitter T <t@x> 1600000000 +0000';
      raw(`${who}\nmergetag object 1\n type commit\n \n note\ngpgsig A\n \n B`, 'utf8');
      raw(`${who}\nencoding UTF-8`, 'utf8');
      raw(`${who}\nencoding nobodys`, 'utf8');
      raw(`${who}\nencoding ISO-8859-1`);
    },
    [
      ...['oneline', 'short', 'medium', 'raw'].map((style) => log(`--pretty=${style}`)),
      log('--format=%an|%s|%b|%B|%f|', '-10'),
      log('-1'),
      log('-1', '--format=%an %s%n%b'),
      ['show', 'HEAD'],
      ['reset', '--hard', 'HEAD~2'],
      ['reset', '--hard', 'HEAD~1'],
    ],
  ],
  'a commit no branch has': [
    (r) => commit(r.git('checkout', '-q', '--detach').write('n', '1\n'), 'nowhere'),
    [s('--all'), s('--branches')],
  ],
  'no tags': [(r) => r.git('tag', '-d', 'v1', 'v2', 'blob'), [s('--tags'), s('--tags', 'side')]],
  'a commit of today': [
    (r) => {
      const at = `${Math.floor(Date.now() / 1000) - 3 * 3600} +0000`;
      const env = { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
      if (native(r.dir, ['commit', '-q', '--allow-empty', '-m', 'x'], env).code !== 0)
        throw new Error('no commit');
    },
    [log('--format=%ar|%cr', '-1'), log('--date=relative', '-1')],
  ],
  'every placeholder': [
    same,
    [
      log(`--format=${EVERY}`),
      log(`--pretty=format:${EVERY}`, '-3', '--decorate=full'),
      log(`--pretty=tformat:${EVERY}`, '-3', '--abbrev=12'),
      log('--format=%s%n%n%-d|', '-3'),
      log('--format=%Cred%h%Creset%C(yellow)%d%C(auto) %s', '-3'),
    ],
  ],
  'what stands between two': [
    same,
    [
      'format:%s',
      'tformat:%s',
      '%s',
      'format:',
      'tformat:',
      'oneline',
      'medium',
      'reference',
    ].flatMap((style) => [log(`--pretty=${style}`, '-3'), log('-z', `--pretty=${style}`, '-3')]),
  ],
  dates: [
    same,
    [
      ...['default', 'iso', 'iso8601', 'iso-strict', 'iso8601-strict', 'rfc', 'rfc2822', 'short'],
      ...[
        'raw',
        'unix',
        'relative',
        'local',
        'iso-local',
        'default-local',
        'rfc-local',
        'raw-local',
      ],
      ...['normal', 'nope', 'nope-local', ''],
    ].map((mode) => log(`--date=${mode}`, '-3', '--format=%ad|%cd')),
  ],
  'dates of the named styles': [
    same,
    [
      log('--date', 'iso', '-2'),
      log('--date=short', '--pretty=fuller', '-1'),
      log('--date=iso', '--pretty=reference', '-1'),
      log('--relative-date', '-1'),
    ],
  ],
  'how many': [
    same,
    [
      ...['-2', '-n2', '-0', '-n0', '-n-1', '--max-count=3', '--max-count=-1', '--skip=2'].map(
        (n) => s(n),
      ),
      s('-n', '2'),
      s('-n 2'),
      s('--max-count= 2'),
      s('-n+2'),
      s('--max-count', '2', '--skip', '1'),
      s('--skip=-1', '-1'),
      s('--reverse', '-3'),
      s('--reverse', '--skip=1', '-3'),
      s('--reverse', '--reverse', '-3'),
      log('-n'),
      log('-n', 'x'),
      log('-nx'),
      log('--max-count=x'),
      log('--skip=x'),
      log('-2x'),
    ],
  ],
  'which side': [
    same,
    [
      s('--merges'),
      s('--no-merges'),
      s('--first-parent'),
      s('--first-parent', 'side'),
      s('--merges', '--skip=1'),
      s('--no-merges', '-2'),
    ],
  ],
  'which revisions': [
    same,
    [
      s('side'),
      s('v1..'),
      s('..side'),
      s('side..main'),
      s('main..side'),
      s('side...main'),
      s('old...side'),
      s('main', '^side'),
      s('^side', 'main', 'old'),
      s('side', 'old'),
      s('v2~1'),
      s('main^2'),
      s('main~1^2', '^main~2'),
      s('--end-of-options', 'v1..side'),
      s('v1..', '--end-of-options', '--', 'a'),
      s('--end-of-options', '--all'),
      s('--end-of-options', 'side', '-1'),
      s('--end-of-options'),
      s('--branches'),
      s('--tags'),
      s('--remotes'),
      s('--branches', '^main'),
      s('--all', '-4'),
      s('main..main'),
      s('origin'),
      s('@'),
      s('@~3..@'),
      s('main', '--not', 'side'),
      s('main', '--not', '--remotes'),
      s('--not', 'side', '--not', 'main'),
      s('--not', '^main', 'v1'),
      s('--not', 'main..side'),
      s('main', 'old', '--not', '--tags', 'side'),
      s('--not', '--all'),
      s('--not', '-1'),
      s('^nope', 'main'),
      s('main', '--not', 'nope'),
      s('blob'),
      s('refs/odd/one'),
    ],
  ],
  'the files a commit changed': [
    same,
    [
      s('--', 'a'),
      s('--', 'd'),
      s('--', 'd/c'),
      s('--', 'd/'),
      s('--', 'a/'),
      s('--', '.'),
      s('--', 's', 'a'),
      s('--', 'nope'),
      s('a'),
      s('main', 'a'),
      s('main', '--', 'a'),
      s('v1..', '--', 'a', 'd'),
      s('side..main', '--', 'd/c'),
      s('side...main', '--', 'd/c'),
      s('--first-parent', '--', 'd', 's'),
      s('--', 'a/x'),
      s('-1', '--', 'a'),
      s('--reverse', '--', 'a'),
      s('--all', '--', 'o'),
    ],
  ],
  'files from a directory': [
    same,
    [
      s('c'),
      s('--', 'c'),
      s('--', '../a'),
      s('.'),
      s('..'),
      s('../a'),
      s('main', '../a'),
      s('../d/c'),
      s('../nope'),
      s('main..../a'),
    ],
    'd',
  ],
  'what is neither': [
    (r) => r.git('branch', 'a').write('side', ''),
    [
      log('nope'),
      log('main', 'nope'),
      log('a'),
      log('side'),
      log('main', 'side'),
      log('nope..main'),
      log('main..nope'),
      log('HEAD~50'),
      log('nope', '--'),
      log('main', 'nope', '--', 'a'),
      log('--', 'side', 'a'),
      log('side', '--'),
      log(''),
      log('', '--'),
      log('-'),
      log('--nope'),
      log('-Z'),
      log('--decorate=x'),
      log('--pretty=x'),
      log('--date'),
    ],
  ],
  'names beside the commits': [
    same,
    [
      log('--oneline', '--decorate'),
      log('--decorate=short', '-3'),
      log('--decorate=full', '-3', '--all'),
      log('--decorate', '--no-decorate', '--oneline', '-1'),
      log('--decorate=no', '--oneline', '-1'),
      log('--decorate=auto', '--oneline', '-1'),
    ],
  ],
  'names of a detached HEAD': [
    (r) => r.git('checkout', '-q', '--detach', 'v2'),
    [log('--decorate', '--oneline', '--all'), log('--format=%D', '-2')],
  ],
  'short names': [
    same,
    [
      log('--abbrev-commit', '-1'),
      log('--abbrev-commit', '--abbrev=10', '--merges'),
      log('--oneline', '--no-abbrev-commit', '-1'),
      log('--oneline', '--no-abbrev', '-1'),
      log('--oneline', '--abbrev=2', '-1'),
      log('--oneline', '--abbrev', '-1'),
      log('--pretty=oneline', '-1'),
      ...['3', '50', '12x', 'x', '', '-1'].map((n) => log('--oneline', `--abbrev=${n}`, '-1')),
    ],
  ],
  ...Object.fromEntries(
    ['5', '12', '99', 'no', 'Off', '', 'auto', '2k'].map((digits) => [
      `core.abbrev '${digits}'`,
      [(r: Repo) => r.git('config', 'core.abbrev', digits), SHORT],
    ]),
  ),
  'short names of many objects, packed and loose': [
    (r) => {
      packed(r, 3000).git('config', 'core.abbrev', '4');
      for (let n = 0; n < 40; n++) dated(r, 'commit', '-q', '--allow-empty', '-m', `n${n}`);
    },
    [log('--format=%h %t %p'), log('--oneline', '--abbrev=5'), ['rev-parse', '--short', 'HEAD~9']],
  ],
  // The number of objects decides.
  ...Object.fromEntries(
    [16_383, 16_384, 65_535, 65_536].map((count) => [
      `short names beside ${count} packed objects`,
      [(r: Repo) => counted(r, count), SHORT],
    ]),
  ),
  'options that change nothing here': [
    same,
    [
      ...['--no-ext-diff', '--no-renames', '--no-textconv', '--no-relative', '--no-follow'],
      ...['--no-show-signature', '--no-mailmap', '--no-source', '--no-color-moved', '-s'],
      ...['--no-commit-id', '--no-decorate-refs', '--no-decorate-refs-exclude'],
    ].map((option) => log(option, '-2')),
  ],
  'what the configuration says': [
    (r) =>
      r
        .git('config', 'log.date', 'iso')
        .git('config', 'log.decorate', 'full')
        .git('config', 'log.abbrevCommit', 'true')
        .git('config', 'format.pretty', 'fuller')
        .git('config', 'pretty.mine', 'format:%h>%s')
        .git('config', 'pretty.at', '%h%d'),
    [
      log('-2'),
      log('-2', '--pretty=mine'),
      log('-2', '--pretty=at'),
      log('-2', '--pretty'),
      log('-1', '--no-decorate', '--date=raw', '--no-abbrev-commit'),
      log('-1', '--format=%ad%d'),
      log('-1', '--pretty=reference'),
      log('-1', '--pretty=reference', '--date=raw'),
    ],
  ],
  'raw as an option and as a setting': [
    (r) =>
      r
        .write('a', 'x')
        .git('stash', '-q')
        .git('config', 'log.decorate', 'short')
        .git('config', 'log.abbrevCommit', 'true')
        .git('config', 'pretty.mine', 'raw'),
    [
      ...['raw', 'r', 'mine', 're'].map((style) => log('-1', `--pretty=${style}`)),
      log('-1', '--format=raw', '--decorate', '--abbrev-commit'),
      ...[
        ['--oneline', '--pretty=raw'],
        ['--oneline', '--pretty=raw', '--pretty=medium'],
        ['--abbrev-commit', '--oneline', '--pretty=raw'],
        ['--no-abbrev-commit', '--oneline', '--pretty=raw'],
        ['--no-abbrev-commit', '--oneline'],
        ['--oneline', '--no-abbrev-commit'],
        ['--pretty=raw', '--oneline'],
      ].map((options) => log('-1', ...options)),
      ['stash', 'list', '--pretty=raw'],
    ],
  ],
  'raw as a setting': [
    (r) => r.git('config', 'format.pretty', 'raw').git('config', 'log.decorate', 'short'),
    [log('-1')],
  ],
  'the sides of a range': [
    (r) => {
      r.git('checkout', '-qb', 'left', 'v1');
      commit(r.write('a', 'l\n'), 'l1');
      dated(r, 'merge', '-q', '-m', 'take side', '-X', 'ours', 'side');
      r.git('checkout', '-q', 'side');
      commit(r.write('a', 'o\n'), 'more');
      r.git('checkout', '-q', 'main');
    },
    [
      ['old...main'],
      ['main...old'],
      ['--reverse', 'old...main'],
      ['--first-parent', 'left...main', 'side'],
      ['left...main', 'side'],
      ['side', 'left...main', '--', 'a'],
      ['left...main', '-2'],
      ['old...main', 'main...old'],
      ['v1..main', '^old'],
    ].map((words) => ['log', '--format=%m %s', ...words]),
  ],
  'merges and none': [
    (r) => r.write('a', 'x').git('stash', '-q'),
    [
      s('--merges', '--no-merges'),
      s('--no-merges', '--merges', '--all'),
      s('--merges', '--no-merges', 'nope'),
      ['stash', 'list', '--merges', '--no-merges'],
      ['stash', 'list', '--merges'],
      ['stash', 'list', '--no-merges'],
    ],
  ],
  // As Next, SvelteKit and Astro name the files of a route.
  'names with brackets': [
    (r) => {
      for (const path of ROUTES) commit(r.write(path, `${path}\n`), path);
      commit(r.write('app/[slug]/page.tsx', '2\n'), 'again');
    },
    [
      ['log', '--oneline', '--', 'app/[slug]/page.tsx'],
      log('--', 'app/[slug]/page.tsx'),
      s('app/[slug]/page.tsx'),
      s('-1', 'main~1', 'app/[slug]'),
      s('app/[slug]/', 'a'),
      s('--', 'app/[nope]/page.tsx'),
      s('app/[nope]/page.tsx'),
      ...ROUTES.map((path) => s('--', path)),
    ],
  ],
  'names with brackets from a directory': [
    (r) => {
      for (const path of ROUTES) commit(r.write(path, `${path}\n`), path);
    },
    [s('page.tsx'), s('[id]/page.tsx'), s('../[slug]/page.tsx'), s('.'), s('../[...rest]')],
    'app/[slug]',
  ],
  'words that are paths': [
    same,
    [
      log('--oneline', 'a', '--decorate'),
      s('a', '--no-decorate'),
      s('a', 'nope', '-1'),
      s('a', 'nope'),
      s('a', 'main'),
      s('nope', 'a'),
      s('main', '-1', 'a'),
      s('main', '--', '-1'),
    ],
  ],
  'names of no object': [
    same,
    ['X', '^X', '--not X', 'main X', 'X..main', 'main...X', 'X~1', 'X --', 'X a'].map((form) =>
      s(...form.replace('X', '1234567890'.repeat(4)).split(' ')),
    ),
  ],
  'files among the packs that are none': [
    (r) => {
      r.write('.git/objects/pack/pack-1.idx', 'junk').write('.git/objects/pack/pack-2.idx', '');
      const oid = native(r.dir, ['rev-parse', 'main']).out.trim();
      r.write(`.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}.bak`, '');
    },
    SHORT,
  ],
  'names of styles': [
    (r) => {
      const of = { one: '%h', two: 'one', oneline: '%H', bad: 'nope', loop: 'pool', pool: 'loop' };
      for (const [name, style] of Object.entries(of)) r.git('config', `pretty.${name}`, style);
    },
    ['one', 'two', 'oneline', 'loop'].map((name) => log(`--pretty=${name}`, '-1')),
  ],
  'a date shown nowhere': [
    (r) => r.git('config', 'log.date', 'format:%Y').git('config', 'log.abbrevCommit', 'yes'),
    [log('--format=%h', '-1'), log('--oneline', '-1'), log('--pretty=short', '-1')],
  ],
  'settings that are wrong': [
    (r) => r.git('config', 'log.date', 'nope'),
    [log('--format=%h', '-1'), log('--format=%h', '--date=iso', '-1')],
  ],
  'dates that run backwards': [
    (r) => {
      for (const [n, at] of [9, 3, 7, 1].entries()) {
        const env = { GIT_COMMITTER_DATE: `16000000${at}0 +0000` };
        native(r.dir, ['commit', '-q', '--allow-empty', '-m', `n${n}`], env);
      }
    },
    [s('-6'), s('main~2..', 'side'), s('main~4..')],
  ],
  'no commit yet': [
    (r) => r.git('checkout', '-q', '--orphan', 'new'),
    [
      log(),
      log('--all', '--oneline'),
      log('HEAD'),
      s('main', '-1'),
      log('--', 'a'),
      log('-n', '0'),
      log('-0'),
    ],
  ],
  'git stash list': [
    (r) => {
      dated(r.write('a', 'x\n'), 'stash', '-q');
      dated(r.write('a', 'y\n'), 'stash', '-q', '-m', 'mine');
    },
    [
      ...[[], ['-1'], ['--skip=1'], ['--reverse'], ['--oneline'], ['--pretty=medium']],
      ...[['--merges'], ['--no-merges'], ['--date=iso'], ['nope'], ['--nope']],
      ['--pretty=format:%H|%gd|%gD|%gs|%gn|%gE|%s|%ai|%an', '-z'],
    ].map((args) => ['stash', 'list', ...args]),
  ],
  'a stash named otherwise in its log': [
    (r) => {
      dated(r.write('a', 'x\n'), 'stash', '-q');
      const oid = native(r.dir, ['rev-parse', 'refs/stash']).out.trim();
      dated(r.git('stash', 'drop', '-q'), 'stash', 'store', '-m', 'other words', oid);
    },
    [
      ['stash', 'list', '--oneline'],
      ['stash', 'list', '--format=%gs|%s'],
      ['stash', 'list'],
    ],
  ],
  'git stash list of nothing': [same, [['stash', 'list']]],
  'a first commit that holds nothing': [
    (r) => {
      r.git('checkout', '-q', '--orphan', 'new').git('rm', '-rqf', '.');
      dated(r, 'commit', '-q', '--allow-empty', '-m', 'nothing');
      commit(r.write('b', '1\n'), 'b').write('e/f', '1\n');
      return commit(r, 'e/f');
    },
    [s(), s('--', '.'), s('--', 'b', 'e'), s('--', 'e/', 'nosuch'), s('--', 'nosuch', 'other')],
  ],
  ...Object.fromEntries(
    ['--stat', '--numstat', '--shortstat', '--name-only', '--name-status'].map((kind) => [
      `what each commit changed, ${kind}`,
      [
        (r: Repo) => {
          r.write('bin', '\0a')
            .write('é', 'x\n')
            .write('d/long/name/of/it', 'y\n'.repeat(300))
            .chmod('a', 0o755);
          commit(r, 'kinds');
          commit(r.write('bin', '\0ab').rm('é').rm('s').link('a', 's').chmod('bin', 0o755), 'more');
          commit(r.chmod('bin', 0o644), 'mode of a binary');
        },
        [
          ...[
            'oneline',
            'medium',
            'short',
            '%s',
            'format:%s',
            '%s%n',
            'reference',
            '',
            'raw',
            'format:',
            'format:%b',
          ].map((style) => log(kind, `--format=${style}`)),
          log(kind, '-z', '--format=%s'),
          log(kind, '-z', '--oneline'),
          log(kind, '-z'),
          s(kind, '--reverse'),
          s(kind, '--first-parent'),
          s(kind, '--', 'a', 'd/'),
          s(kind, '--', './'),
          s(kind, '-s'),
          s('-s', kind),
          log(kind, '-z', '--format=format:'),
          s(kind, 'v1..side'),
        ],
      ],
    ]),
  ),
  'several of these options': [
    same,
    [
      ...[s('--stat', '--numstat', '--shortstat'), s('--stat', '--name-only')],
      ...[
        s('--stat=30,8,1'),
        s('--stat=,8'),
        s('--stat-width=20'),
        s('--stat-count', '1', '--stat=30'),
      ],
      ...[s('--stat=x'), s('--stat-width=x'), s('--stat-width'), s('--stat=1,2,3,4')],
      ...[s('--numstat=1'), s('--stat=0')],
      s('--name-only', '-s', '--stat', '-1'),
      s('-s', '--name-only', '--stat', '-1'),
      s('--name-only', '-s', '--name-status', '-1'),
      s('--name-only', '--name-status', '-s', '-1'),
    ],
  ],
  'narrow names': [
    same,
    [0, 1, 2, 3, 4]
      .flatMap((n) => [s('-3', `--stat=80,${n}`), s('-3', `--stat-name-width=${n}`)])
      .concat(['width', 'graph-width', 'count'].map((part) => s('--stat', `--stat-${part}=0`)))
      .concat([s('--name-only', '--name-status')]),
  ],
  'a file that became a directory': [
    (r) => commit(r.rm('a').write('a/b', '1\n'), 'directory'),
    [s('--name-status', '--', 'a/'), s('--name-status', '--', 'a'), s('--stat', '--', 'a/b')],
  ],
  'files from above': [
    same,
    [s('--name-only', '--', '../'), s('--name-only', '--', './'), s('--stat', '--', '../a')],
    'd',
  ],
  'what changed in a file that is lost': [
    (r) => lose(r, 'main:a'),
    [s('--name-only'), s('--name-status', '--', 'a')],
  ],
  'git diff by the whole path': [
    (r) => {
      commit(r.write('lib/a', '1\n').write('lib.txt', '1\n').write('lib-a', '1\n'), 'lib');
      return r.write('lib/a', '2\n').write('lib.txt', '2\n').write('lib-a', '2\n');
    },
    ['--stat', '--numstat', '--name-only', '--name-status'].flatMap((kind) => [
      ['diff', kind],
      ['diff', kind, 'HEAD'],
    ]),
  ],
  'git diff of names': [
    (r) => {
      commit(
        r.write('é', '1\n').write('t\tb', '1\n').write('l', '1\n').write('ok', '1\n'),
        'names',
      );
      r.write('é', '2\n').write('t\tb', '2\n').write('ok', '2\n').rm('l').link('a', 'l').rm('b');
      return r.write('n é', 'new\n').git('add', 'n é');
    },
    ['--name-only', '--name-status'].flatMap((kind) => [
      ...[
        ['diff', kind],
        ['diff', kind, '--cached'],
        ['diff', kind, 'HEAD'],
        ['diff', kind, 'HEAD~1', 'HEAD'],
        ['diff', kind, 'HEAD~1'],
      ],
    ]),
  ],
  'git diff of names as they are': [
    (r) => {
      commit(r.write('é', '1\n'), 'names');
      return r.write('é', '2\n').git('config', 'core.quotePath', 'off');
    },
    ['--name-only', '--stat', '--numstat'].map((kind) => ['diff', kind]),
  ],
  'what a history cut short changed': [
    (r) => r.write('.git/shallow', native(r.dir, ['rev-parse', 'main~2']).out),
    [s('--stat')],
  ],
  'git diff of a range': [
    (r) => {
      r.git('checkout', '-qb', 'apart', 'v1');
      commit(r.write('a', 'apart\n'), 'apart').git('checkout', '-q', 'main');
      return commit(r.write('app/[slug]/page.tsx', 'page\n'), 'route').write('b', '2\n');
    },
    [
      ...['--stat', '--name-only', '--name-status', '--numstat'].flatMap((kind) => [
        ['diff', kind, 'apart..main'],
        ['diff', kind, 'apart...main'],
        ['diff', kind, 'main...', '--', 'a'],
      ]),
      ['diff', '--name-only', '..apart'],
      ['diff', '--name-only', 'apart...HEAD', 'app/[slug]/page.tsx'],
      ['diff', '--name-only', 'main~1..HEAD', '--', 'app/[slug]/page.tsx'],
      ['diff', '--name-only', 'main..nope'],
      ['diff', '--name-only', 'nope...main'],
      ['diff', 'main..main'],
    ],
  ],
  'git diff in numbers': [
    (r) => {
      r.write('bin', '\0a').write('é', 'x\n').write('d/deep/long/n', 'y\n'.repeat(300));
      commit(r, 'kinds').write('bin', '\0ab').write('new', '1').git('add', 'new');
      return r.write('new', '1\n').write('a', '7').rm('é');
    },
    ['--stat', '--numstat', '--shortstat', '--stat=40']
      .flatMap((kind) => [
        ...[
          ['diff', kind],
          ['diff', kind, '--cached'],
          ['diff', kind, 'HEAD~1', 'HEAD'],
        ],
        ...[
          ['diff', kind, 'HEAD~1'],
          ['diff', kind, 'HEAD', '--', 'a'],
          ['diff', kind, 'HEAD', 'HEAD'],
        ],
      ])
      .concat([['diff', '--stat', '--name-only', 'HEAD', '--', 'a']]),
  ],
  'a range from a file': [same, [s('blob..main'), s('main..blob'), s('^blob', 'main'), s('-0')]],
  'a commit is lost': [
    (r) => lose(r, 'main~2'),
    [
      s(),
      s('-1'),
      s('-2'),
      s('--skip=1'),
      s('--reverse'),
      s('--all'),
      s('--remotes'),
      s('--branches'),
      s('--', 'a'),
      s('--', 'b'),
      s('-1', '--', 'nosuch'),
      s('main~1..main'),
      s('main~2..main'),
      s('main~2...main'),
      s('main~2'),
      s('^main~2', 'main'),
      s('old..main'),
      s('--first-parent'),
    ],
  ],
  'one side of a merge is lost': [
    (r) => {
      r.git('checkout', '-qb', 'lost', 'v1');
      commit(r.write('l', '1\n'), 'l1');
      commit(r.write('l', '2\n'), 'l2');
      r.git('checkout', '-q', 'main');
      dated(r, 'merge', '-q', '--no-edit', 'lost');
      commit(r.write('n', '1\n'), 'n');
      lose(r, 'lost');
    },
    [
      s(),
      s('--first-parent'),
      s('--', 'a'),
      s('--', 'l'),
      s('--first-parent', '--', 'l'),
      s('main~2..main'),
      s('main~2..main', '--', 'n'),
      s('main~2..main', '--', 'l'),
    ],
  ],
  'a history cut short': [
    (r) => r.write('.git/shallow', native(r.dir, ['rev-parse', 'main~2']).out),
    [log('--oneline'), log('--format=%h %p'), s('--', 'a')],
  ],
  'a merge where the fetch ended': [
    (r) => r.write('.git/shallow', native(r.dir, ['rev-parse', 'v2^{}']).out),
    [
      log(),
      log('--format=%h|%P|%p|%d|%D'),
      ...['raw', 'fuller', 'oneline'].map((style) => log(`--pretty=${style}`, '--decorate')),
      log('--pretty=raw', '--decorate=full', '-1', 'v2'),
      s('--merges'),
      s('--no-merges', '--first-parent'),
      s('--name-status'),
      s('--stat'),
    ],
  ],
};

/** Takes the object away, as a disk or a stopped fetch does. */
const lose = (r: Repo, rev: string): void => {
  const oid = native(r.dir, ['rev-parse', rev]).out.trim();
  rmSync(join(r.dir, '.git/objects', oid.slice(0, 2), oid.slice(2)));
};

describe('git log beside git', () => {
  for (const [name, [setup, lines, cwd]] of Object.entries(ROWS)) {
    it(name, async () => {
      const { git, rifty } = await session(setup, lines, cwd, { TZ: 'UTC' });
      // `stash list` ended with 1 whatever its `log` ended with.
      if (older && name === 'git stash list')
        for (const said of git.said as { code: number }[]) if (said.code === 1) said.code = 128;
      expect(rifty.said).toEqual(git.said);
    });
  }

  // git 2.56: each side of a merge goes on from its own name of the file. 2.53 has one name for all.
  it('follow goes through a merge', async () => {
    const text = 'a whole line\nanother whole line\nlast line\n';
    const credit = ['--follow', '--diff-filter=AC', '--max-count=1', '--'];
    const lines = [
      s('--follow', '--name-status', '--', 'new'),
      s('--follow', '--no-merges', '--', 'new'),
      s('--follow', '--skip=1', '--', 'new'),
      s('--follow', '--first-parent', '--name-status', '--', 'new'),
      s(...credit, 'new'),
      s(...credit, 'inside'),
    ];
    const { git, rifty } = await session((r) => {
      commit(r.write('old', text).write('memo', `memo\n${text}`), 'create');
      r.git('checkout', '-qb', 'topic');
      commit(r.move('old', 'new'), 'topic renames');
      r.git('checkout', '-q', 'main');
      commit(r.write('old', `${text}more\n`), 'main edits');
      r.git('merge', '-q', '--no-commit', 'topic').git('mv', 'memo', 'inside');
      commit(r, 'merge');
    }, lines);
    const out = [
      'main edits\n\nM\told\ntopic renames\n\nR100\told\tnew\ncreate\n\nA\told\n',
      'topic renames\ncreate\n',
      'topic renames\ncreate\n',
      'merge\n\nR100\told\tnew\nmain edits\n\nM\told\ncreate\n\nA\told\n',
      'create\n',
      'create\n',
    ];
    expect(rifty.said).toMatchObject(out.map((out) => ({ code: 0, out, err: '' })));
    if (!older) expect(rifty.said).toEqual(git.said);
  });

  it('follow with --first-parent goes on along a side that is a tip too', async () => {
    const lines = [s('--follow', '--name-status', '--all', '--first-parent', '--', 'new')];
    const { git, rifty } = await session((r) => {
      commit(r.write('kept', 'all of it\n'), 'create');
      r.git('checkout', '-qb', 'topic');
      commit(r.move('kept', 'right'), 'topic renames');
      r.git('checkout', '-q', 'main');
      commit(r.move('kept', 'new'), 'main renames');
      dated(r, 'merge', '-qs', 'ours', '-m', 'merge', 'topic');
    }, lines);
    const out =
      'main renames\n\nR100\tkept\tnew\ntopic renames\n\nR100\tkept\tright\ncreate\n\nA\tkept\n';
    expect(rifty.said).toMatchObject([{ code: 0, out, err: '' }]);
    if (!older) expect(rifty.said).toEqual(git.said);
  });

  it('names unsupported combinations instead of listing unfiltered changes', async () => {
    const { rifty } = await session(
      (r) => {
        commit(r.move('b', 'renamed'), 'rename');
      },
      [
        s('--diff-filter=R', '--stat'),
        s('--follow', '--reverse', '--', 'renamed'),
        s('--follow', '--', '[id]'),
        ['-c', 'diff.renames=copies', ...s('--diff-filter=C')],
        ['stash', 'list', '--diff-filter=A'],
      ],
    );
    expect(rifty.said).toMatchObject(
      [
        'log.rename-stat',
        'log.reverse-filter',
        'log.follow-glob',
        'log.copies',
        'stash.list.diff-filter',
      ].map((name) => ({ code: 128, err: expect.stringContaining(`git.${name}`) })),
    );
  });

  it('a byte of a character is refused by name', async () => {
    const { rifty } = await session(same, [log('--format=%xc3%xa9')]);
    expect(rifty.said).toMatchObject([
      { code: 128, err: expect.stringContaining('git.log.format.%xc3') },
    ]);
  });

  it('a length git refuses in core.abbrev is refused', async () => {
    for (const digits of ['3', '-1', 'yes', 'x']) {
      const lines = [log('--oneline'), ['rev-parse', '--short', 'HEAD']];
      const { git, rifty } = await session((r) => r.git('config', 'core.abbrev', digits), lines);
      const codes = (said: unknown[]) => said.map((one) => (one as { code: number }).code);
      expect(codes(rifty.said)).toEqual(codes(git.said));
      expect(rifty.said).toMatchObject(lines.map(() => ({ out: '' })));
    }
  });

  it('a revision rifty cannot read is refused by name, not taken for a file', async () => {
    const { rifty } = await session(same, [log('HEAD@{1}'), log('main..HEAD@{1}')]);
    const err = expect.stringContaining('git.revspec.reflog');
    expect(rifty.said).toMatchObject([
      { code: 128, err },
      { code: 128, err },
    ]);
  });

  it('a pattern, magic and a search are refused by name without `--` too', async () => {
    const words = [
      ['*.ts'],
      ['main', 'd/*'],
      ['.', ':!d'],
      ['--', 'd/[!a]'],
      ['--', '[ad]'],
      ['main', '--', '[d]/c'],
      ['--', 'd\\/c'],
      [':/three'],
    ];
    const { rifty } = await session(
      same,
      [...words, ['main^!'], ['v1~1^!'], ['main^@']].map((each) => s(...each)),
    );
    expect(
      (rifty.said as { err: string }[]).map(({ err }) => /git\.[\w.-]+/.exec(err)?.[0]),
    ).toEqual([
      ...Array(7).fill('git.log.glob-pathspec'),
      'git.revspec.message',
      ...Array(3).fill('git.revspec.syntax'),
    ]);
  });

  it('a pattern is refused by name in git diff', async () => {
    const lines = [
      ['--', '*.ts'],
      ['HEAD', '--', 'd/*'],
      ['HEAD~1', '--', ':!d'],
    ];
    const { rifty } = await session(
      same,
      lines.map((words) => ['diff', '--name-only', ...words]),
    );
    const err = expect.stringContaining('git.diff.glob-pathspec');
    expect(rifty.said).toMatchObject(lines.map(() => ({ code: 128, err })));
  });

  it('a pack index of version 1 is refused by name', async () => {
    const { rifty } = await session(
      (r) => r.git('-c', 'pack.indexVersion=1', 'repack', '-qad'),
      [['rev-parse', '--short', 'HEAD'], log('-1'), log('-1', '--decorate')],
    );
    const err = expect.stringContaining('git.pack-index');
    expect(rifty.said).toMatchObject([
      { code: 128, err },
      { code: 128, err },
      { code: 128, err },
    ]);
  });

  it('a revert quotes the first line as it is', async () => {
    for (const text of ['    bug\n', '\n \n  fix: foo  \n\nline\n', 'one\ntwo\n']) {
      const { git, rifty } = await session(
        (r) => {
          writeFileSync(join(r.dir, '.git/MSG'), text);
          r.git('config', 'core.editor', 'true');
          dated(r.write('a', 'x'), 'commit', '-qa', '--cleanup=verbatim', '-F', '.git/MSG');
        },
        [['revert', 'HEAD'], log('-1', '--format=%s|%B')],
      );
      const words = (said: unknown[]) =>
        (said[1] as { out: string }).out.replace(/[0-9a-f]{40}/, '');
      expect(words(rifty.said)).toBe(words(git.said));
    }
  });

  it('the stashes of a repository with SHA-256 names are listed', async () => {
    const { git, rifty } = await session(
      (r) => {
        r.rm('.git').git('init', '-q', '-b', 'main', '--object-format=sha256');
        commit(r, 'one');
        for (const text of ['x', 'y']) r.write('a', text).git('stash', '-q', '-m', text);
      },
      [['stash', 'list']],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('a stash is logged at the time and in the zone of its commit', async () => {
    vi.stubEnv('TZ', 'Asia/Kolkata');
    try {
      const { rifty } = await session(
        (r) => r.write('a', 'x\n'),
        [['stash'], ['stash', 'list', '--date=raw', '--format=%gd %cd']],
      );
      const { out } = rifty.said[1] as { out: string };
      expect(out).toMatch(/^stash@\{(\d+ \+0530)\} \1\n$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
