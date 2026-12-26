import type { OpenFile } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import {
  E_INVAL,
  E_SUCCESS,
  FSTFLAGS_ATIM,
  FSTFLAGS_ATIM_NOW,
  FSTFLAGS_MTIM,
  FSTFLAGS_MTIM_NOW,
  errToWasiErrno,
} from './shared.ts';

const KNOWN = FSTFLAGS_ATIM | FSTFLAGS_ATIM_NOW | FSTFLAGS_MTIM | FSTFLAGS_MTIM_NOW;

/** `*_filestat_set_times`: a time neither given nor `NOW` keeps its value. `follow`: a final link. */
export function setTimes(
  path: string | OpenFile,
  follow: boolean,
  atim: bigint,
  mtim: bigint,
  flags: number,
): number {
  if (
    flags & ~KNOWN ||
    (flags & FSTFLAGS_ATIM && flags & FSTFLAGS_ATIM_NOW) ||
    (flags & FSTFLAGS_MTIM && flags & FSTFLAGS_MTIM_NOW)
  )
    return E_INVAL;
  const mirror = syncMirror();
  try {
    const old =
      typeof path !== 'string'
        ? path.statSync()
        : follow
          ? mirror.statSync(path)
          : mirror.lstatSync(path);
    const now = Date.now();
    const pick = (ns: bigint, given: number, atNow: number, kept: number | undefined) =>
      given ? Number(ns) / 1e6 : atNow ? now : (kept ?? now);
    const atime = pick(atim, flags & FSTFLAGS_ATIM, flags & FSTFLAGS_ATIM_NOW, old.atime);
    const mtime = pick(mtim, flags & FSTFLAGS_MTIM, flags & FSTFLAGS_MTIM_NOW, old.mtime);
    if (flags === 0) return E_SUCCESS;
    if (typeof path !== 'string') path.utimes(atime, mtime);
    else if (follow) mirror.utimes(path, atime, mtime);
    else mirror.lutimesSync(path, atime, mtime);
    return E_SUCCESS;
  } catch (err) {
    return errToWasiErrno(err);
  }
}
