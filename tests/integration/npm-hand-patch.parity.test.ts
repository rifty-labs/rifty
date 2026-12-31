/**
 * A file of an installed package edited by hand, then another dependency added: npm 11.21.3 leaves
 * the package that does not change as it is, whatever is left of its record of the tree
 * (`node_modules/.package-lock.json`) and of the lock, also when the install fails. Rifty, with and
 * without COI, in each state of the record.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';
import { recordMatchesDisk, stateOf } from './fixtures/npm-tree-state.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({
    plain: { '1.0.0': {} },
    extra: { '1.0.0': {} },
    broken: { '1.0.0': { scripts: { install: 'exit 6' } } },
    built: { '1.0.0': { scripts: { postinstall: 'echo built >> index.js' } } },
  });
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
