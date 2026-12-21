/**
 * Guest-namespace translation for compound/batched FastSyncMirror RPCs (open, mkdirp, batch).
 */
import type { FastSyncMirror, FsBatchItemReply, FsBatchOp } from '@riftydev/runtime-js/internal';
import { VfsError, normalizePath } from '@riftydev/vfs/internal';
import type { GuestLayout, GuestResolution } from './guest-layout.ts';

export type MountResolution = Extract<GuestResolution, { kind: 'mount' }>;

export interface NamespaceFastContext {
  readonly layout: GuestLayout;
  readonly fast: FastSyncMirror;
  resolve(path: string, write?: boolean): GuestResolution;
  writable(path: string): MountResolution;
  existing(path: string): MountResolution;
  removable(path: string): MountResolution;
  toGuestPath(ownerPath: string): string;
}

const OPEN_FLAG_CREATE = 1;
const OPEN_FLAG_TRUNC = 4;
const OPEN_FLAG_WRITABLE = 64;

function ownerToGuestOrKeep(ctx: NamespaceFastContext, ownerPath: string): string {
  try {
    return ctx.toGuestPath(ownerPath);
  } catch {
    return ownerPath;
  }
}

export function namespaceOpenFast(
  ctx: NamespaceFastContext,
  path: string,
  flags: number,
  mode: number,
): { readonly real: string; readonly existed: boolean } {
  const guest = normalizePath(path);
  const mutates = (flags & (OPEN_FLAG_CREATE | OPEN_FLAG_TRUNC | OPEN_FLAG_WRITABLE)) !== 0;
  const resolved = mutates ? ctx.writable(guest) : ctx.resolve(guest, false);
  if (resolved.kind !== 'mount') throw new VfsError('ELINK', guest);
  if (mutates && resolved.mount.guest === guest) throw new VfsError('EISDIR', guest);
  const res = ctx.fast.openFastSync(resolved.owner, flags, mode);
  return { real: guest, existed: res.existed };
}

export function namespaceMkdirpFast(
  ctx: NamespaceFastContext,
  path: string,
  mode: number,
): string | null {
  const guest = normalizePath(path);
  const resolved = ctx.resolve(guest, true);
  if (
    resolved.kind === 'virtual' ||
    (resolved.kind === 'mount' && resolved.mount.guest === guest)
  ) {
    return null;
  }
  if (resolved.kind !== 'mount') throw new VfsError('ELINK', guest);
  const firstOwner = ctx.fast.mkdirpFastSync(resolved.owner, mode);
  return firstOwner === null ? null : ownerToGuestOrKeep(ctx, firstOwner);
}

export function namespaceExecBatch(
  ctx: NamespaceFastContext,
  ops: readonly FsBatchOp[],
): readonly FsBatchItemReply[] {
  const translated: FsBatchOp[] = [];
  const guestPaths: string[] = [];
  const translatedIdx: number[] = [];
  const out: Array<FsBatchItemReply | undefined> = new Array(ops.length);

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i] as FsBatchOp;
    try {
      let next: FsBatchOp;
      let guestPath = '';
      switch (item.op) {
        case 'mkdir': {
          guestPath = normalizePath(item.path);
          const r = ctx.resolve(guestPath, true);
          if (r.kind === 'virtual' || (r.kind === 'mount' && r.mount.guest === guestPath)) {
            out[i] = item.recursive
              ? { ok: true, value: null }
              : { ok: false, code: 'EEXIST', path: guestPath, message: `EEXIST: ${guestPath}` };
            continue;
          }
          if (r.kind !== 'mount') {
            ctx.writable(guestPath);
            throw new VfsError('ELINK', guestPath);
          }
          next = { ...item, path: r.owner };
          break;
        }
        case 'writeFile':
        case 'writeRange': {
          guestPath = normalizePath(item.path);
          const r = ctx.writable(guestPath);
          if (r.mount.guest === guestPath) throw new VfsError('EISDIR', guestPath);
          next = { ...item, path: r.owner };
          break;
        }
        case 'copyFile': {
          const s = ctx.existing(item.src);
          const d = ctx.writable(item.dst);
          guestPath = normalizePath(item.dst);
          next = {
            op: 'copyFile',
            src: s.owner,
            dst: d.owner,
            ...(item.excl ? { excl: true } : {}),
          };
          break;
        }
        case 'symlink': {
          guestPath = normalizePath(item.path);
          const r = ctx.resolve(guestPath);
          if (r.kind === 'virtual' || (r.kind === 'mount' && r.mount.guest === guestPath)) {
            throw new VfsError('EEXIST', guestPath);
          }
          next = { op: 'symlink', target: item.target, path: ctx.writable(guestPath).owner };
          break;
        }
        case 'rename': {
          const s = ctx.removable(item.src);
          const d = ctx.writable(item.dst);
          guestPath = normalizePath(item.src);
          if (d.mount.guest === normalizePath(item.dst)) {
            throw new VfsError('EPERM', d.mount.guest, `EPERM: ${d.mount.guest} is a mount point`);
          }
          if (s.mount !== d.mount) {
            throw new VfsError('EXDEV', guestPath, 'EXDEV: cross-device link not permitted');
          }
          next = { op: 'rename', src: s.owner, dst: d.owner };
          break;
        }
        case 'chmod':
        case 'utimes': {
          guestPath = normalizePath(item.path);
          const r = ctx.resolve(guestPath, true);
          if (r.kind === 'absent') throw new VfsError('ENOENT', guestPath);
          if (r.kind === 'virtual') throw new VfsError('EPERM', guestPath);
          next = { ...item, path: r.owner };
          break;
        }
        case 'unlink': {
          guestPath = normalizePath(item.path);
          const r = ctx.removable(guestPath);
          next = { op: 'unlink', path: r.owner };
          break;
        }
        case 'open': {
          guestPath = normalizePath(item.path);
          const mutates =
            (item.flags & (OPEN_FLAG_CREATE | OPEN_FLAG_TRUNC | OPEN_FLAG_WRITABLE)) !== 0;
          const r = mutates ? ctx.writable(guestPath) : ctx.resolve(guestPath, false);
          if (r.kind !== 'mount') throw new VfsError('ELINK', guestPath);
          if (mutates && r.mount.guest === guestPath) throw new VfsError('EISDIR', guestPath);
          next = { ...item, path: r.owner };
          break;
        }
      }
      translatedIdx.push(i);
      guestPaths.push(guestPath);
      translated.push(next);
    } catch (error) {
      if (error instanceof VfsError) {
        out[i] = { ok: false, code: error.code, path: error.path, message: error.message };
      } else {
        throw error;
      }
    }
  }

  if (translated.length > 0) {
    const replies = ctx.fast.execBatchSync(translated);
    for (let j = 0; j < translated.length; j++) {
      const origIdx = translatedIdx[j] as number;
      const op = ops[origIdx] as FsBatchOp;
      const rep = replies[j] as FsBatchItemReply;
      if (rep.ok) {
        if (op.op === 'open' && rep.value && typeof rep.value === 'object') {
          const val = rep.value as { readonly real: string; readonly existed: boolean };
          out[origIdx] = {
            ok: true,
            value: { real: guestPaths[j] as string, existed: val.existed },
          };
        } else if (op.op === 'mkdir' && typeof rep.value === 'string') {
          out[origIdx] = { ok: true, value: ownerToGuestOrKeep(ctx, rep.value) };
        } else {
          out[origIdx] = rep;
        }
      } else {
        out[origIdx] = {
          ok: false,
          code: rep.code,
          path: ownerToGuestOrKeep(ctx, rep.path),
          message: rep.message,
        };
      }
    }
  }

  return out as readonly FsBatchItemReply[];
}
