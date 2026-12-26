/**
 * Another process between a walk's check and the operation (concurrency, `fault-classes.md`): an
 * exclusive create, a rename and a hard link over a real store whose other writer acts at one
 * moment both the walk of every name and its proof by the directory reach — the store's answer
 * for the final name, or the operation's own store call. Each row is an answer before the
 * one-call directory proof (vfs `links-direct.test.ts`) and after it.
 *
 * Declared, not Node's: an exclusive create is a check and a create (a file put between them is
 * taken or overwritten: backlog `runtime-js/fs-open-create-in-one-step.md`); a link put on the way
 * after the walk reaches the program as the store's `ELINK` (backlog
 * `vfs/link-put-after-the-walk-is-elink.md`).
 */
import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import fs from './fs.ts';

/** The other writer's acts in this row: each row's moment must come, exactly once. */
let acted = 0;
afterEach(() => {
  resetSyncMirror();
  expect(acted).toBe(1);
  acted = 0;
});

const DIR = '/w/a/b/c';
const bytes = (text: string) => new TextEncoder().encode(text);

/**
 * A real store shared with another writer, which acts once: `before` the first store call `name`
 * on `path` (its first argument) runs, or `after` it answered.
 */
function shared(
  name: string,
  path: string,
  when: 'before' | 'after',
  other: (raw: FsSync) => void,
) {
  const raw = new MemoryFsSync();
  raw.mkdirSync(DIR, { recursive: true });
  raw.mkdirSync('/w/elsewhere', { recursive: true });
  raw.writeFileSync('/w/src', bytes('S'));
  raw.writeFileSync(`${DIR}/f`, bytes('F'));
  const act = (prop: string, args: unknown[]) => {
    if (acted > 0 || prop !== name || args[0] !== path) return;
    acted++;
    other(raw);
  };
  setSyncMirror(
    new Proxy(raw, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (when === 'before') act(String(prop), args);
          try {
            return value.apply(target, args);
          } finally {
            if (when === 'after') act(String(prop), args);
          }
        };
      },
    }),
  );
  return raw;
}

const outcome = (fn: () => unknown): string => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    return `${code} ${syscall}`;
  }
};
const read = (raw: FsSync, path: string) => new TextDecoder().decode(raw.readFileBytesSync(path));
const putFile = (path: string) => (raw: FsSync) => raw.writeFileSync(path, bytes('X'));
/** `DIR` moved aside, a link to `/w/elsewhere` in its place. */
const swapDirForLink = (raw: FsSync) => {
  raw.renameSync(DIR, `${DIR}-old`);
  raw.symlinkSync('/w/elsewhere', DIR);
};

describe('a file put at the name once the store answered it free', () => {
  it("writeFile 'wx' overwrites it", () => {
    const raw = shared('lstatSync', `${DIR}/n`, 'after', putFile(`${DIR}/n`));
    expect(outcome(() => fs.writeFileSync(`${DIR}/n`, 'W', { flag: 'wx' }))).toBe('ok');
    expect(read(raw, `${DIR}/n`)).toBe('W');
  });

  it("open 'wx' takes it, emptied", () => {
    const raw = shared('lstatSync', `${DIR}/n`, 'after', putFile(`${DIR}/n`));
    expect(outcome(() => fs.closeSync(fs.openSync(`${DIR}/n`, 'wx')))).toBe('ok');
    expect(read(raw, `${DIR}/n`)).toBe('');
  });

  it('copyFile COPYFILE_EXCL overwrites it', () => {
    const raw = shared('lstatSync', `${DIR}/n`, 'after', putFile(`${DIR}/n`));
    const copy = () => fs.copyFileSync('/w/src', `${DIR}/n`, fs.constants.COPYFILE_EXCL);
    expect(outcome(copy)).toBe('ok');
    expect(read(raw, `${DIR}/n`)).toBe('S');
  });

  it('link answers EPERM, as for a free name', () => {
    shared('lstatSync', `${DIR}/n`, 'after', putFile(`${DIR}/n`));
    expect(outcome(() => fs.linkSync(`${DIR}/f`, `${DIR}/n`))).toBe('EPERM link');
  });
});

describe('the directory replaced by a link to another', () => {
  it("once the name was answered free: writeFile 'wx' creates in the link's target", () => {
    const raw = shared('lstatSync', `${DIR}/n`, 'after', swapDirForLink);
    expect(outcome(() => fs.writeFileSync(`${DIR}/n`, 'W', { flag: 'wx' }))).toBe('ok');
    expect(read(raw, '/w/elsewhere/n')).toBe('W');
  });

  it("before the name is answered: writeFile 'wx' meets the store's ELINK", () => {
    shared('lstatSync', `${DIR}/n`, 'before', swapDirForLink);
    expect(outcome(() => fs.writeFileSync(`${DIR}/n`, 'W', { flag: 'wx' }))).toBe('ELINK open');
  });

  it("before the new name is answered: link meets the store's ELINK", () => {
    shared('lstatSync', `${DIR}/n`, 'before', swapDirForLink);
    expect(outcome(() => fs.linkSync(`${DIR}/f`, `${DIR}/n`))).toBe('ELINK link');
  });

  it("before the rename: the store's ELINK, nothing moved", () => {
    const raw = shared('renameSync', '/w/src', 'before', swapDirForLink);
    expect(outcome(() => fs.renameSync('/w/src', `${DIR}/n`))).toBe('ELINK rename');
    expect(read(raw, '/w/src')).toBe('S');
  });
});

describe('a file put at the destination before the rename', () => {
  it('is replaced, as rename(2) replaces one', () => {
    const raw = shared('renameSync', '/w/src', 'before', putFile(`${DIR}/n`));
    expect(outcome(() => fs.renameSync('/w/src', `${DIR}/n`))).toBe('ok');
    expect([read(raw, `${DIR}/n`), raw.existsSync('/w/src')]).toEqual(['S', false]);
  });
});
