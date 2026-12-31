/**
 * A file of an installed package edited by hand, then another dependency added: npm 11.21.3 leaves
 * the package that does not change as it is, whatever is left of its record of the tree
 * (`node_modules/.package-lock.json`) and of the lock, also when the install fails. Rifty, with and
 * without COI, in each state of the record.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';
import { recordMatchesDisk, stateOf } from './fixtures/npm-tree-state.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  const parts = Object.entries({
    'package.json': '{"name":"deep","version":"1.0.0"}',
    'lib/index.js': '// 1.0.0\n',
  }).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
  });
  const deep = await gzip(concat(...parts, TAR_TRAILER));
  const published = {
    plain: { '1.0.0': {} },
    extra: { '1.0.0': {} },
    broken: { '1.0.0': { scripts: { install: 'exit 6' } } },
    built: { '1.0.0': { scripts: { postinstall: 'echo built >> index.js' } } },
    holder: {
      '1.0.0': { bundleDependencies: ['inner'], dependencies: { inner: '1.0.0' }, bundled: {} },
    },
    patcher: { '1.0.0': { scripts: { postinstall: 'echo patched >> ../plain/index.js' } } },
    deep: { '1.0.0': {} },
  };
  beside = await npmBesideRifty(published, { 'deep@1.0.0': deep });
});
afterAll(() => beside?.close());

const PATCH = 'module.exports = "my own";\n';
const HOUR = 3_600_000;
const project = (dependencies: object): Files => ({
  'package.json': JSON.stringify({ name: 'app', version: '1.0.0', dependencies }),
});
type Project = Awaited<ReturnType<NpmBesideRifty['riftyProject']>>;
type State =
  | 'the record is there'
  | 'the record is deleted'
  | 'the tree is copied in'
  | 'another session'
  | 'the package is newer than the record'
  | 'the lock is deleted'
  | 'the lock and the record are deleted';

/** The tree of `npm install` with `first`, its file edited, the record and lock as `state` says. */
async function prepare(p: Project, state: State, first: Files, copy: Files): Promise<void> {
  if (state === 'the tree is copied in') await p.write(copy);
  else {
    await p.write(first);
    await p.run('npm install');
  }
  await p.date('node_modules', new Date(Date.now() - HOUR));
  await p.write({ 'node_modules/plain/index.js': PATCH });
  if (state === 'the package is newer than the record')
    await p.date('node_modules/plain', new Date());
  if (state.includes('record are deleted') || state === 'the record is deleted')
    await p.run('rm node_modules/.package-lock.json');
  if (state.includes('lock')) await p.run('rm -f package-lock.json');
  if (state === 'another session' && 'reopen' in p)
    await (p as { reopen(): Promise<void> }).reopen();
}

const STATES: readonly State[] = [
  'the record is there',
  'the record is deleted',
  'the tree is copied in',
  'another session',
  'the package is newer than the record',
  'the lock is deleted',
  'the lock and the record are deleted',
];

/** `path` in the lock and the record without where it came from, as npm writes it from the disk. */
function unknown(outcome: Outcome, path: string): void {
  const lock = JSON.parse(outcome.own['package-lock.json']!);
  for (const tree of [lock, outcome.record] as { packages: Record<string, object> }[]) {
    const {
      resolved: _resolved,
      integrity: _integrity,
      ...rest
    } = tree.packages[path] as Record<string, unknown>;
    tree.packages[path] = rest;
  }
  (outcome.own as Record<string, string>)['package-lock.json'] =
    `${JSON.stringify(lock, null, 2)}\n`;
}

/** What a failed install leaves of the package that did not change. */
const ofPlain = ({ code, installed }: Outcome) => ({
  code,
  plain: Object.fromEntries(
    Object.entries(installed).filter(([path]) => path.startsWith('node_modules/plain/')),
  ),
});

it.each(
  STATES.flatMap((state) => (['extra', 'broken'] as const).map((add) => [state, add] as const)),
)('%s, then `%s` is added: the edited package stays as it is', async (state, add) => {
  const first = project({ plain: '1.0.0' });
  const source = await beside.npmProject();
  await source.write(first);
  const made = await source.run('npm install');
  const copy = {
    ...made.own,
    ...made.installed,
    'node_modules/.package-lock.json': `${JSON.stringify(made.record, null, 2)}\n`,
  };
  const npm = await beside.npmProject();
  await npm.run('mkdir -p "$npm_config_logs_dir"');
  // npm has no sessions: its tree is the one it left.
  await prepare(
    npm as unknown as Project,
    state === 'another session' ? 'the record is there' : state,
    first,
    copy,
  );
  await npm.write(project({ plain: '1.0.0', [add]: '1.0.0' }));
  const theirs = await npm.run('npm install');
  expect(theirs.installed['node_modules/plain/index.js'], 'npm').toBe(PATCH);
  for (const tier of ['coi', 'no-coi'] as const) {
    const rifty = await beside.riftyProject(tier);
    await prepare(rifty, state, first, copy);
    await rifty.write(project({ plain: '1.0.0', [add]: '1.0.0' }));
    const ours = await rifty.run('npm install');
    if (add === 'broken') expect(ofPlain(ours), tier).toEqual(ofPlain(theirs));
    else {
      // npm leaves out what it does not know of `plain`; rifty asks (`installed-packages-are-fetched-again`).
      if (state === 'the lock and the record are deleted') unknown(ours, 'node_modules/plain');
      expect(stateOf(ours), `${tier}: ${ours.output}`).toEqual(stateOf(theirs));
      expect(recordMatchesDisk(ours), tier).toEqual([]);
    }
  }
});

it('a package with an install script and no record of the tree is put anew, its script runs again (npm keeps it)', async () => {
  const npm = await beside.npmProject();
  const rifty = await beside.riftyProject('coi');
  for (const p of [npm, rifty]) {
    await p.write(project({ built: '1.0.0' }));
    await p.run('npm install');
    await p.write({ 'node_modules/built/index.js': PATCH });
    await p.run('rm node_modules/.package-lock.json');
    await p.write(project({ built: '1.0.0', extra: '1.0.0' }));
  }
  const [theirs, ours] = [await npm.run('npm install'), await rifty.run('npm install')];
  expect(theirs.installed['node_modules/built/index.js']).toBe(PATCH);
  // Declared (compat "`npm install` over an existing `node_modules`"): its script may not have run.
  expect(ours.installed['node_modules/built/index.js']).toBe('// 1.0.0\nbuilt\n');
});

const RECORDS = ['the record is there', 'the record is deleted', 'another session'] as const;
/** `edit` of an installed tree, then a second `npm install`: npm's outcome and rifty's on both tiers. */
async function secondInstall(
  first: Files,
  record: (typeof RECORDS)[number],
  edit: (p: Project) => Promise<void>,
): Promise<{ theirs: Outcome; ours: (readonly [tier: string, Outcome])[] }> {
  const npm = (await beside.npmProject()) as unknown as Project;
  const ours: (readonly [string, Outcome])[] = [];
  const run = async (p: Project, isNpm: boolean) => {
    await p.write(first);
    await p.run('npm install');
    await p.date('node_modules', new Date(Date.now() - HOUR));
    await edit(p);
    if (record === 'the record is deleted') await p.run('rm node_modules/.package-lock.json');
    if (record === 'another session' && !isNpm) {
      await p.run('rm -f node_modules/.rifty-install-stamp.json');
      await p.reopen();
    }
    return await p.run('npm install');
  };
  const theirs = await run(npm, true);
  for (const tier of ['coi', 'no-coi'] as const)
    ours.push([tier, await run(await beside.riftyProject(tier), false)]);
  return { theirs, ours };
}

it.each(
  RECORDS.flatMap((record) =>
    (
      [
        ['names another version', '{"name":"inner","version":"2.0.0"}'],
        ['is torn', '{"name":'],
      ] as const
    ).map(([name, text]) => [record, name, text] as const),
  ),
)(
  '%s, package.json of a bundled package %s: it stays, as all of its owner',
  async (record, _name, text) => {
    const inner = 'node_modules/holder/node_modules/inner/package.json';
    const { theirs, ours } = await secondInstall(project({ holder: '1.0.0' }), record, (p) =>
      p.write({ [inner]: text }),
    );
    expect(theirs.installed[inner]).toBe(text);
    // With no record npm writes the version it finds into the lock; rifty the tarball's.
    const isWhole = record !== 'the record is deleted';
    const shown = (outcome: Outcome) => (isWhole ? stateOf(outcome) : outcome.installed);
    for (const [tier, outcome] of ours)
      expect(shown(outcome), `${tier}: ${outcome.output}`).toEqual(shown(theirs));
  },
);

it.each([
  ['the record is there', 'other bits', `sha512-${'A'.repeat(86)}==`],
  ['another session', 'other bits', `sha512-${'A'.repeat(86)}==`],
  // As npm writes it of a tree it found with neither lock nor record.
  ['another session', 'no bits', undefined],
] as const)(
  '%s and names %s of the same version than the lock: the package is put anew whole',
  async (record, _, integrity) => {
    const { theirs, ours } = await secondInstall(project({ plain: '1.0.0' }), record, async (p) => {
      const { record: tree } = await p.run('true');
      const packages = tree!.packages as Record<string, object>;
      packages['node_modules/plain'] = { ...packages['node_modules/plain'], integrity };
      await p.write({
        'node_modules/plain/index.js': '// of the other bits\n',
        'node_modules/plain/only-there.js': '',
      });
      await p.date('node_modules', new Date(Date.now() - HOUR));
      await p.write({ 'node_modules/.package-lock.json': JSON.stringify(tree) });
    });
    expect(theirs.installed['node_modules/plain/index.js']).toBe('// 1.0.0\n');
    for (const [tier, outcome] of ours)
      expect(stateOf(outcome), `${tier}: ${outcome.output}`).toEqual(stateOf(theirs));
  },
);

it.each([
  ['a file', 'node_modules/plain/index.js', '../../src/mine.js'],
  ['a file, to nothing', 'node_modules/plain/index.js', '../../src/gone.js'],
  ['a directory', 'node_modules/deep/lib', '../../src'],
])(
  'a link of the user in the place of %s of a package stays, and what it leads to',
  async (_, path, to) => {
    const first = {
      ...project({ plain: '1.0.0', deep: '1.0.0' }),
      'src/mine.js': PATCH,
      'src/index.js': PATCH,
    };
    const { theirs, ours } = await secondInstall(first, 'the record is deleted', (p) =>
      p.link(to, path),
    );
    expect(theirs.own).toMatchObject({ 'src/mine.js': PATCH });
    for (const [tier, outcome] of ours)
      expect(stateOf(outcome), `${tier}: ${outcome.output}`).toEqual(stateOf(theirs));
  },
);

it.each(['the record is deleted', 'another session'] as const)(
  '%s, a script that adds to a neighbour runs again: over the published neighbour, once in all',
  async (record) => {
    const first = project({ plain: '1.0.0', patcher: '1.0.0' });
    const { theirs, ours } = await secondInstall(first, record, async () => {});
    expect(theirs.installed['node_modules/plain/index.js']).toBe('// 1.0.0\npatched\n');
    for (const [tier, outcome] of ours)
      expect(stateOf(outcome), `${tier}: ${outcome.output}`).toEqual(stateOf(theirs));
  },
);

it.each([
  [
    '',
    'a script runs again: an edit in any package is lost (npm runs none, keeps it)',
    '// 1.0.0\n',
  ],
  [' --ignore-scripts', 'no script runs again: the edit stays, as in npm', PATCH],
])('no record, a package with a script in the tree, `npm install%s`: %s', async (flag, _, left) => {
  const at = 'node_modules/plain/index.js';
  for (const p of [await beside.npmProject(), await beside.riftyProject('coi')]) {
    await p.write(project({ plain: '1.0.0', built: '1.0.0' }));
    await p.run('npm install');
    await p.write({ [at]: PATCH });
    await p.run('rm node_modules/.package-lock.json');
    const { installed } = await p.run(`npm install${flag}`);
    // Declared (compat "`npm install` over an existing `node_modules`").
    expect(installed[at]).toBe('keep' in p ? PATCH : left);
  }
});
