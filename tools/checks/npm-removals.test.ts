import { expect, it } from 'vitest';
import { findRemovals } from './npm-removals.mjs';

const names = (source: string) => findRemovals(source, 'x.ts').map(({ name }) => name);

it('finds a removal or a move by any spelling', () => {
  expect(names("await vfs.rm(path, { force: true }); fs['unlinkSync'](path);")).toEqual([
    'rm',
    'unlinkSync',
  ]);
  expect(names('const { rename, rm: take } = host; run(fs.rmSync);')).toEqual([
    'rename',
    'rm',
    'rmSync',
  ]);
});

it('leaves reading and writing alone', () => {
  expect(names('await vfs.writeFile(path, text); remover.remove(path); names.delete(a);')).toEqual(
    [],
  );
});
