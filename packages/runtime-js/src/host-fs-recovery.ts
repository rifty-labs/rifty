import { dirname, normalizePath } from '@riftydev/vfs/internal/pure';
import {
  type FsOperation,
  PROGRAM_DIRS,
  type ToolchainActivationState,
  type ToolchainRecoveryTimes,
} from './protocol.ts';

const absolute = (path: string): string => normalizePath(path.startsWith('/') ? path : `/${path}`);
const contains = (parent: string, path: string): boolean =>
  parent === '/' || parent === path || path.startsWith(`${parent}/`);

/** `path` with each recorded link on it followed, name by name: a `..` after a link leaves its target. */
function through(links: ReadonlyMap<string, string>, path: string): string {
  const pending = path.split('/').filter(Boolean);
  let walked: string[] = [];
  for (let hops = 0; pending.length > 0; ) {
    const name = pending.shift() as string;
    if (name === '.') continue;
    if (name === '..') {
      walked.pop();
      continue;
    }
    const target = links.get(`/${[...walked, name].join('/')}`);
    if (target === undefined) {
      walked.push(name);
      continue;
    }
    // A loop: the realm answered ELOOP, the operation did not succeed.
    if (++hops > 40) return `/${[...walked, name, ...pending].join('/')}`;
    if (target.startsWith('/')) walked = [];
    pending.unshift(...target.split('/').filter(Boolean));
  }
  return `/${walked.join('/')}`;
}

/** Memory starts with the boot's directories: what the host writes before a first install or command
 * is known too. */
export function recoveryStart(backend: 'opfs' | 'memory' | null): ToolchainActivationState | null {
  return backend === 'memory'
    ? { cwd: '/', bindings: [], files: [], directories: PROGRAM_DIRS, vfsBackend: 'memory' }
    : null;
}

/** Update the existing acknowledged recovery image, never infer failed effects. */
export function applyRecoveryFsOperation(
  state: ToolchainActivationState | null,
  op: FsOperation,
  /** The realm's, with its acknowledgement. */
  changed: ToolchainRecoveryTimes = {},
): ToolchainActivationState | null {
  if (
    state === null ||
    op.op === 'readFile' ||
    op.op === 'readdir' ||
    op.op === 'stat' ||
    op.op === 'flush'
  )
    return state;
  let files = [...state.files];
  let directories = [...(state.directories ?? [])];
  let links = [...(state.links ?? [])];
  let modes = Object.entries(state.modes ?? {});
  let times = Object.entries(state.times ?? {});
  const linkMap = new Map(links.map((link) => [link.path, link.target]));
  // rm/rename act on the name: links before it are followed, the name itself is not.
  const named = (path: string): string =>
    path === '/'
      ? path
      : absolute(`${through(linkMap, dirname(path))}/${path.slice(path.lastIndexOf('/') + 1)}`);
  const addParents = (path: string): void => {
    for (let next = path; next !== '/'; next = dirname(next))
      if (!directories.includes(next)) directories.push(next);
  };
  if (op.op === 'writeFile') {
    const path = through(linkMap, absolute(op.path));
    files = files.filter((file) => file.path !== path);
    files.push({
      path,
      data: typeof op.data === 'string' ? new TextEncoder().encode(op.data) : op.data,
    });
    addParents(dirname(path));
  } else if (op.op === 'mkdir') addParents(through(linkMap, absolute(op.path)));
  else if (op.op === 'rm') {
    // rm acts on the name: a final link is removed, not followed.
    const path = named(absolute(op.path));
    files = files.filter((file) => !contains(path, file.path));
    directories = directories.filter((dir) => !contains(path, dir));
    links = links.filter((link) => !contains(path, link.path));
    modes = modes.filter(([p]) => !contains(path, p));
    times = times.filter(([p]) => !contains(path, p));
  } else if (op.op === 'rename') {
    const source = named(absolute(op.sourcePath));
    const target = named(absolute(op.targetPath));
    if (source === target) return state;
    const moved = files
      .filter((file) => contains(source, file.path))
      .map((file) => ({ ...file, path: target + file.path.slice(source.length) }));
    files = files
      .filter((file) => !contains(source, file.path) && !contains(target, file.path))
      .concat(moved);
    const movedDirs = directories
      .filter((dir) => contains(source, dir))
      .map((dir) => target + dir.slice(source.length));
    directories = directories
      .filter((dir) => !contains(source, dir) && !contains(target, dir))
      .concat(movedDirs);
    const moveTo = (path: string): string => target + path.slice(source.length);
    links = links
      .filter((link) => !contains(target, link.path) || contains(source, link.path))
      .map((link) => (contains(source, link.path) ? { ...link, path: moveTo(link.path) } : link));
    const move = <T>(entries: [string, T][]): [string, T][] =>
      entries
        .filter(([p]) => !contains(target, p) || contains(source, p))
        .map(([p, value]) => [contains(source, p) ? moveTo(p) : p, value]);
    modes = move(modes);
    times = move(times);
  }
  times.push(...Object.entries(changed));
  return Object.freeze({
    ...state,
    files: Object.freeze([...files].sort((a, b) => a.path.localeCompare(b.path))),
    directories: Object.freeze([...directories].sort()),
    ...(state.links === undefined && links.length === 0
      ? {}
      : { links: Object.freeze(links.sort((a, b) => a.path.localeCompare(b.path))) }),
    ...(state.modes === undefined && modes.length === 0
      ? {}
      : { modes: Object.freeze(Object.fromEntries(modes)) }),
    ...(state.times === undefined ? {} : { times: Object.freeze(Object.fromEntries(times)) }),
  });
}
