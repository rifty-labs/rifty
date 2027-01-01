import { ShellCommandLifecycleError } from '@riftydev/shell/child-commands';
import { VfsError } from '@riftydev/vfs/internal';
import { type GuestLayout, guestText, ownerToGuestPath } from './guest-layout.ts';

/** The owner's words and errors as the guest namespace names them (ADR-0531). */
export function guestMessage(layout: GuestLayout, message: string): string {
  return guestText(layout, message) || '/';
}

function namespaceError(layout: GuestLayout, error: unknown): unknown {
  if (error instanceof AggregateError) {
    return new AggregateError(
      error.errors.map((entry) => namespaceError(layout, entry)),
      guestMessage(layout, error.message),
      { cause: error },
    );
  }
  if (error instanceof ShellCommandLifecycleError) {
    return new ShellCommandLifecycleError(guestMessage(layout, error.message), { cause: error });
  }
  if (error instanceof VfsError) {
    // An open file with no name left has no path in its errors.
    const path = (error.path && ownerToGuestPath(layout, error.path)) ?? error.path;
    return new VfsError(error.code, path, guestMessage(layout, error.message), { cause: error });
  }
  if (error instanceof Error) {
    const translated = new Error(guestMessage(layout, error.message), { cause: error });
    translated.name = error.name;
    const details = error as Error & { readonly code?: unknown; readonly path?: unknown };
    if (typeof details.code === 'string') Object.assign(translated, { code: details.code });
    if (typeof details.path === 'string') {
      Object.assign(translated, { path: guestMessage(layout, details.path) });
    }
    return translated;
  }
  return typeof error === 'string' ? guestMessage(layout, error) : error;
}

export function rethrowNamespaceError(layout: GuestLayout, error: unknown): never {
  throw namespaceError(layout, error);
}
