/**
 * Node v24.16.0's glob, `lib/internal/fs/glob.js` with Node's own minimatch 10.2.5: `fs.glob`,
 * `fs.globSync`, `fs.promises.glob`, `path.matchesGlob`. The first call of a realm reads it, a file
 * (ADR-0640), over rifty's `fs` and `path`.
 */
import { loadBuiltin, primordials } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';
import { fileURLToPathPosix, isNodeUrl } from '../../internal/posix-file-url.ts';
import { Dirent, type Stats } from '../fs-stats.ts';
import { basename, dirname, isAbsolute, join, resolve } from '../path.ts';
import { publicNodeProcess } from '../process-public.ts';
import { nodeGlobOver } from './from-file.ts';

interface Glob {
  glob(): AsyncGenerator<unknown, void, unknown>;
  globSync(): unknown[];
}
interface NodeGlob {
  readonly Glob: new (pattern: unknown, options: unknown) => Glob;
  matchGlobPattern(path: unknown, pattern: unknown, windows: boolean): boolean;
}

/** `internal/assert` (`exclude` patterns under a `cwd` that is not a path). */
function assert(value: unknown): void {
  if (value) return;
  throw Object.assign(
    new Error(
      'This is caused by either a bug in Node.js or incorrect usage of Node.js internals.\n' +
        'Please open an issue with this stack trace at https://github.com/nodejs/node/issues\n',
    ),
    { code: 'ERR_INTERNAL_ASSERTION' },
  );
}

type Members = Readonly<Record<string, (...args: unknown[]) => unknown>>;
/**
 * The builtin's functions of the moment. Node takes them at a program's first glob, so one replaced
 * before is used; a realm can run a second program here, which must not get the first one's.
 */
const current = (id: string, names: readonly string[]): Members =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => (loadBuiltin(id) as Members)[name]?.(...args),
    ]),
  );

function host() {
  const process = publicNodeProcess() as { readonly platform: string };
  /** `internal/fs/utils`: the entry of a path the pattern names outright. */
  class DirentFromStats extends Dirent {
    constructor(name: string, stats: Stats, parentPath: string) {
      super({
        name,
        isFile: stats.isFile(),
        isDirectory: stats.isDirectory(),
        isSymbolicLink: stats.isSymbolicLink(),
        parentPath,
      });
    }
  }
  const modules: Readonly<Record<string, unknown>> = {
    fs: current('fs', ['lstatSync', 'readdirSync', 'realpathSync', 'statSync']),
    'fs/promises': current('fs/promises', ['lstat', 'readdir', 'realpath', 'stat']),
    path: { basename, dirname, isAbsolute, join, resolve },
    'internal/util': {
      kEmptyObject: Object.freeze({ __proto__: null }),
      isWindows: process.platform === 'win32',
      isMacOS: process.platform === 'darwin',
    },
    'internal/validators': validators,
    'internal/fs/utils': { DirentFromStats },
    'internal/errors': {
      codes: { ERR_INVALID_ARG_TYPE },
      hideStackFrames: <F>(f: F): F => f,
    },
    'internal/assert': assert,
    'internal/url': {
      toPathIfFileURL: (value: unknown) => (isNodeUrl(value) ? fileURLToPathPosix(value) : value),
    },
  };
  return { primordials, process, bind: (id: string) => modules[id] };
}

let loaded: NodeGlob | undefined;
function nodeGlob(): NodeGlob {
  loaded ??= nodeGlobOver(host()) as NodeGlob;
  return loaded;
}

export const newGlob = (pattern: unknown, options: unknown): Glob =>
  new (nodeGlob().Glob)(pattern, options);
export const matchGlobPattern: NodeGlob['matchGlobPattern'] = (...args) =>
  nodeGlob().matchGlobPattern(...args);
