import type { FsSync } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { hasDependencyTree } from './project-deps.ts';

const MODULES = '/app/node_modules';
const OWN = `${MODULES}/@acme/types/index.d.ts`;
const SEED = { '/app/index.html': 'page', [OWN]: new TextEncoder().encode('export {};\n') };
const write = (fs: FsSync, path: string, text: string) => {
  fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(path, new TextEncoder().encode(text));
};
const asDefined = (fs: FsSync) => write(fs, OWN, 'export {};\n');

// An open puts the definition's files there before packages; what the user put there or changed stands.
it.each<[string, boolean, (fs: FsSync) => void]>([
  ['none', false, () => {}],
  ['an empty directory', false, (fs) => fs.mkdirSync(MODULES, { recursive: true })],
  ["rifty's record", false, (fs) => write(fs, `${MODULES}/.rifty-install-stamp.json`, '{}')],
  ["the definition's file", false, asDefined],
  ["the definition's file as text", false, (fs) => write(fs, `${MODULES}/text.js`, 'text')],
  ['the directory it was in', false, (fs) => fs.mkdirSync(`${MODULES}/@acme`, { recursive: true })],
  ["the definition's file, edited", true, (fs) => write(fs, OWN, 'export {}; // mine\n')],
  ['a directory in its place', true, (fs) => write(fs, `${OWN}/mine.txt`, 'mine')],
  [
    'a link in its place',
    true,
    (fs) => {
      write(fs, '/app/mine.d.ts', 'export {};\n');
      fs.mkdirSync(`${MODULES}/@acme/types`, { recursive: true });
      fs.symlinkSync('/app/mine.d.ts', OWN);
    },
  ],
  [
    'a file beside it',
    true,
    (fs) => {
      asDefined(fs);
      write(fs, `${MODULES}/@acme/types/mine.d.ts`, 'mine');
    },
  ],
  ['a package', true, (fs) => write(fs, `${MODULES}/kleur/index.js`, 'kleur')],
])('node_modules holds %s: a tree that stands is %s', (_, stands, make) => {
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/app', { recursive: true });
  make(fsSync);
  expect(hasDependencyTree(fsSync, '/app', { ...SEED, [`${MODULES}/text.js`]: 'text' })).toBe(
    stands,
  );
});
