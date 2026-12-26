/**
 * The store calls an exclusive create, a rename and a hard link make before the operation itself
 * (in a guest each is an exchange with the owner): with no link before the final name, one call
 * proves the walk of a path's directory (a store refuses a link on its way, ADR-0596); a link on
 * it takes the walk, as before. Errors: `link-direct-walks.case.ts` (parity), races:
 * runtime-js `fs-link-walk-race.fault.test.ts`; over the guest bridge: `fs-link-direct-guest.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { hardLink } from './hard-link.ts';
import { MemoryFsSync } from './internal/index.ts';
import { LinkResolvingFsSync } from './links.ts';
import { askedPath } from './path.ts';

const DIR = '/a/b/c/d/e';

/** A view over a real store whose every call is written down as `name path…`. */
function counted() {
  const store = new MemoryFsSync();
  store.mkdirSync(`${DIR}/sub`, { recursive: true });
  store.writeFileSync(`${DIR}/f`, new Uint8Array([1]));
  store.symlinkSync('/a/b', '/m');
  const calls: string[] = [];
  const spy = new Proxy(store, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push([String(prop), ...args.filter((a) => typeof a === 'string')].join(' '));
        return value.apply(target, args);
      };
    },
  });
  return { view: new LinkResolvingFsSync(spy), calls };
}

const at = (path: string) => askedPath(path, '/');
const code = (fn: () => unknown): string => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    return (error as { code: string }).code;
  }
};

describe('a path with no link before its final name: one store call for its directory', () => {
  it('exclusive create, depth 6: the directory, the name, then the create', () => {
    const { view, calls } = counted();
    view.create(at(`${DIR}/new`), (entry) => calls.push(`call ${entry}`), true);
    expect(calls).toEqual([`lstatSync ${DIR}`, `lstatSync ${DIR}/new`, `call ${DIR}/new`]);
  });

  it('exclusive create of a name taken: EEXIST after the same two calls', () => {
    const { view, calls } = counted();
    expect(code(() => view.create(at(`${DIR}/f`), () => calls.push('call'), true))).toBe('EEXIST');
    expect(calls).toEqual([`lstatSync ${DIR}`, `lstatSync ${DIR}/f`]);
  });

  it('rename, depth 6: each directory once, then the rename', () => {
    const { view, calls } = counted();
    view.rename(at(`${DIR}/f`), at(`${DIR}/sub/g`));
    expect(calls).toEqual([
      `lstatSync ${DIR}`,
      `lstatSync ${DIR}/sub`,
      `renameSync ${DIR}/f ${DIR}/sub/g`,
    ]);
  });

  it('hard link, depth 6: the existing name, the new name’s directory, the new name', () => {
    const { view, calls } = counted();
    expect(code(() => hardLink(view, at(`${DIR}/f`), at(`${DIR}/n`)))).toBe('EPERM');
    expect(calls).toEqual([`lstatSync ${DIR}/f`, `lstatSync ${DIR}`, `lstatSync ${DIR}/n`]);
  });

  it('a name in the root: no directory call, as the walk makes none', () => {
    const { view, calls } = counted();
    view.create(at('/new'), (entry) => calls.push(`call ${entry}`), true);
    view.rename(at('/m'), at('/m2'));
    expect(calls).toEqual(['lstatSync /new', 'call /new', 'renameSync /m /m2']);
  });

  it('a link in the middle: the refused proof, then the walk that follows it', () => {
    const { view, calls } = counted();
    view.create(at('/m/c/d/e/new'), (entry) => calls.push(`call ${entry}`), true);
    expect(calls).toEqual([
      'lstatSync /m/c/d/e',
      'lstatSync /m',
      'readlinkSync /m',
      'lstatSync /a',
      'lstatSync /a/b',
      'lstatSync /a/b/c',
      'lstatSync /a/b/c/d',
      'lstatSync /a/b/c/d/e',
      `lstatSync ${DIR}/new`,
      'call /m/c/d/e/new',
    ]);
  });
});
