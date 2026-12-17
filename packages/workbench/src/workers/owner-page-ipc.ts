import type { IpcFrame } from '@riftydev/kernel';

export const OWNER_BOOTSTRAP = 'rifty.workbench-owner/v1';

// One kernel entry per Worker. Only the owner runs both halves, before any
// project opens. Guest objects cross a Worker boundary before reaching it.
let post: ((frame: IpcFrame) => void) | undefined;

/** Bind before installNodeRuntime wraps MessagePort for guest transfers and marks. */
export function bindOwnerPagePort(port: MessagePort): void {
  post = port.postMessage.bind(port);
}

export function claimOwnerPageSend(): (payload: unknown) => boolean {
  const process = globalThis.process;
  const send = post;
  if (send === undefined) throw new Error('Workbench owner requires its private page port');
  post = undefined;
  return (payload: unknown): boolean => {
    if (!process.connected) return false;
    send({ kind: 'ipc:message', payload });
    return true;
  };
}
