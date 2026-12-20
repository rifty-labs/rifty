// A host compiled with `exactOptionalPropertyTypes` passes its turn's optional signal on.
import type { RuntimeFs } from '../../src/host-fs.ts';

export function forward(fs: RuntimeFs, turn: { readonly signal?: AbortSignal | undefined }) {
  const { signal } = turn;
  return [
    fs.readFile('/a', { signal }),
    fs.readFile('/a', { encoding: 'utf8', signal }),
    fs.writeFile('/a', 'x', { signal }),
    fs.readdir('/', { signal }),
    fs.stat('/a', { signal }),
    fs.mkdir('/d', { recursive: true, signal }),
    fs.rename('/a', '/b', { signal }),
    fs.rm('/a', { recursive: true, signal }),
    fs.flush({ signal }),
  ];
}
