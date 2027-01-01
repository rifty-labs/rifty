import { dirname } from '@riftydev/vfs/internal/pure';
import { validateActivationState } from './internal/toolchain-input.ts';
import {
  type FsChange,
  type FsOperation,
  PROGRAM_DIRS,
  type ToolchainActivationState,
} from './protocol.ts';
import type { RuntimeEvent } from './runtime-event.ts';

const contains = (parent: string, path: string): boolean =>
  parent === '/' || parent === path || path.startsWith(`${parent}/`);

/** Memory starts with the boot's directories: what the host writes before a first install or command
 * is known too. */
export function recoveryStart(backend: 'opfs' | 'memory' | null): ToolchainActivationState | null {
  return backend === 'memory'
    ? { cwd: '/', bindings: [], files: [], directories: PROGRAM_DIRS, vfsBackend: 'memory' }
    : null;
}

/**
 * Update the existing acknowledged recovery image, never infer failed effects. The realm tells where
 * it acted: a program may have changed links and directories the image still has.
 */
export function applyRecoveryFsOperation(
  state: ToolchainActivationState | null,
  op: FsOperation,
  /** Absent: the operation changed nothing. */
  changed?: FsChange,
): ToolchainActivationState | null {
  if (state === null || changed === undefined) return state;
  const [at, target] = changed.at as readonly [string, string?];
  let files = [...state.files];
  let directories = [...(state.directories ?? [])];
  let links = [...(state.links ?? [])];
  let modes = Object.entries(state.modes ?? {});
  let times = Object.entries(state.times ?? {});
  const drop = (gone: (path: string) => boolean): void => {
    files = files.filter((file) => !gone(file.path));
    directories = directories.filter((dir) => !gone(dir));
    links = links.filter((link) => !gone(link.path));
    modes = modes.filter(([path]) => !gone(path));
    times = times.filter(([path]) => !gone(path));
  };
  /** `path` is a directory in the realm, each one on the way too. */
  const stand = (path: string): void => {
    for (let next = path; next !== '/'; next = dirname(next)) {
      if (directories.includes(next)) continue;
      drop((other) => other === next);
      directories.push(next);
    }
  };
  if (op.op === 'writeFile') {
    if (files.some((file) => file.path === at)) files = files.filter((file) => file.path !== at);
    else drop((path) => contains(at, path));
    files.push({
      path: at,
      data: typeof op.data === 'string' ? new TextEncoder().encode(op.data) : op.data,
    });
    stand(dirname(at));
  } else if (op.op === 'mkdir') stand(at);
  else if (op.op === 'rm') drop((path) => contains(at, path));
  else if (op.op === 'rename' && target !== undefined && target !== at) {
    // A program's own file: its bytes are not here, and what it replaced is all there is.
    if (![...files, ...links].some(({ path }) => contains(at, path)) && !directories.includes(at))
      return state;
    const moved = (path: string): string =>
      contains(at, path) ? target + path.slice(at.length) : path;
    drop((path) => contains(target, path));
    files = files.map((file) => ({ ...file, path: moved(file.path) }));
    directories = directories.map(moved);
    links = links.map((link) => ({ ...link, path: moved(link.path) }));
    modes = modes.map(([path, mode]) => [moved(path), mode]);
    times = times.map(([path, pair]) => [moved(path), pair]);
    stand(dirname(target));
  }
  const known = new Set([...files, ...links].map(({ path }) => path).concat(directories));
  times.push(...Object.entries(changed.times).filter(([path]) => known.has(path)));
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

/** The page's own copy, for the next realm. */
export function detachedRecovery(state: ToolchainActivationState): ToolchainActivationState {
  return Object.freeze({
    ...state,
    files: Object.freeze(
      state.files.map((file) =>
        Object.freeze({ path: file.path, data: new Uint8Array(file.data) }),
      ),
    ),
  });
}

/** Of a resident that ended, in memory storage. What the check refuses is told on `stderr`, as its Worker
 * tells what it cannot read or clone, and never replaces the page's own. Never throws: the exit comes next. */
export function residentRecovery(
  state: unknown,
  emit: (event: RuntimeEvent) => void,
): ToolchainActivationState | null {
  const tell = (reason: string) =>
    emit({ type: 'stderr', chunk: `[rifty] the files it wrote are not kept: ${reason}\n` });
  try {
    return validateActivationState(state, 'resident recovery state');
  } catch (error) {
    try {
      tell((error as Error).message);
    } catch {
      tell('unknown error'); // it names a path, which may be too long
    }
    return null;
  }
}
