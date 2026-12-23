/**
 * What `find` leaves of a tree, against GNU findutils 4.10: every condition × action of
 * `fixtures/find/removals.mjs`, over both stores (`removals.json`: status and removed paths).
 */
import { readFileSync } from 'node:fs';
import { type FsSync, OpfsFsSync } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';

const at = (name: string) => new URL(`../fixtures/find/${name}`, import.meta.url);
const { entries, lists } = (await import(at('removals.mjs').href)) as {
  readonly entries: Readonly<Record<string, readonly [what: number | string | null, age: number]>>;
  readonly lists: readonly string[];
};
const { outcomes, rows } = JSON.parse(readFileSync(at('removals.json'), 'utf8')) as {
  readonly outcomes: readonly (readonly [status: number, gone: readonly string[]])[];
  readonly rows: readonly number[];
};

function plant(fs: FsSync): void {
  fs.mkdirSync('/w', {});
  const now = Date.now();
  for (const [name, [what]] of Object.entries(entries)) {
    if (what === null) fs.mkdirSync(`/w/${name}`, { recursive: true });
    else if (typeof what === 'number') fs.writeFileSync(`/w/${name}`, new Uint8Array(what));
    else fs.symlinkSync(what, `/w/${name}`);
  }
  for (const [name, [, age]] of Object.entries(entries))
    fs.lutimesSync(`/w/${name}`, now - age, now - age);
}

const refuse = () => Promise.reject(new Error('replica only'));
const stores: ReadonlyArray<readonly [string, () => FsSync]> = [
  ['MemoryFsSync', () => new MemoryFsSync()],
  [
    'OpfsFsSync',
    () =>
      new OpfsFsSync(
        { kind: 'directory', name: '' } as unknown as FileSystemDirectoryHandle,
        { readFile: refuse, writeFile: refuse, rm: refuse },
        {
          replica: {
            assertWritable: () => {},
            commit: async () => ({ base: false }),
            closeAfter: () => {},
          },
        },
      ),
  ],
];

/** The lists by start path and action: what a failure is called. */
const groups = new Map<string, number[]>();
for (const [i, list] of lists.entries()) {
  const start = list.slice(0, list.indexOf(' '));
  const action = list.slice(Math.max(list.lastIndexOf('-delete'), list.lastIndexOf('-exec')));
  const name = `${start} … ${action}`;
  groups.set(name, [...(groups.get(name) ?? []), i]);
}

it('the table is of these lists', () => expect(rows.length).toBe(lists.length));

describe.each(stores)('over %s', (_name, make) => {
  beforeEach(() => void vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
  afterEach(() => void vi.restoreAllMocks());

  it.each([...groups])('%s', async (_group, of) => {
    const wrong: Record<string, unknown> = {};
    for (const i of of) {
      const fs = make();
      plant(fs);
      const sh = new Shell({ cwd: '/w', fileSystem: fs });
      const words = lists[i]!.split(' ').map((word) => `'${word}'`);
      const { exitCode } = await sh.run(`find ${words.join(' ')}`);
      const names = new Set<string>();
      const visit = (dir: string): void => {
        for (const { name, isDirectory } of fs.readdirSync(`/w/${dir}`)) {
          names.add(dir + name);
          if (isDirectory) visit(`${dir}${name}/`);
        }
      };
      visit('');
      const gnu = outcomes[rows[i]!]!;
      const rifty = [exitCode, Object.keys(entries).filter((name) => !names.has(name))];
      if (JSON.stringify(gnu) !== JSON.stringify(rifty)) wrong[lists[i]!] = { gnu, rifty };
    }
    expect(wrong).toEqual({});
  });
});
