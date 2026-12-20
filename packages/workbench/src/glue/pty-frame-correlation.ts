/** Owner frames name the run/operation they answer; a mismatch with the page's record is a protocol bug. */
import type { OwnerToPageFrame } from './pty-protocol.ts';

export class PtyProtocolInvariantError extends Error {
  override name = 'PtyProtocolInvariantError';
}

type Owner = { readonly sid: string; readonly rid?: string };

/** The page's records: which session owns a run, which run/session an operation belongs to. */
export interface PtyCorrelations {
  runSid(rid: string): string | undefined;
  resize(opId: string): Owner | undefined;
  stdin(opId: string): Owner | undefined;
  sessionResize(opId: string): Owner | undefined;
  close(opId: string): Owner | undefined;
  complete(opId: string): Owner | undefined;
}

function check(
  type: OwnerToPageFrame['type'],
  received: string,
  expected: string | undefined,
): void {
  if (expected !== undefined && received !== expected) {
    throw new PtyProtocolInvariantError(
      `${type} correlation mismatch: received ${received}; expected ${expected}`,
    );
  }
}

function key(owner: Owner, opId?: string): string {
  return [owner.sid, owner.rid, opId].filter((part) => part !== undefined).join('/');
}

function checkRun(
  frame: OwnerToPageFrame & Owner & { rid: string },
  c: PtyCorrelations,
  opId?: string,
): void {
  const sid = c.runSid(frame.rid);
  check(
    frame.type,
    key(frame, opId),
    sid === undefined ? undefined : key({ sid, rid: frame.rid }, opId),
  );
}

function checkOp(
  frame: OwnerToPageFrame & Owner & { opId: string },
  owner: Owner | undefined,
): void {
  const received = key(
    { sid: frame.sid, ...('rid' in frame ? { rid: frame.rid } : {}) },
    frame.opId,
  );
  check(frame.type, received, owner === undefined ? undefined : key(owner, frame.opId));
}

export function assertFrameCorrelation(frame: OwnerToPageFrame, c: PtyCorrelations): void {
  switch (frame.type) {
    case 'pty:run-ready':
    case 'pty:chunk':
    case 'pty:exit':
    case 'pty:drained':
      checkRun(frame, c);
      break;
    case 'pty:resize-ack':
      checkRun(frame, c, frame.opId);
      checkOp(frame, c.resize(frame.opId));
      break;
    case 'pty:stdin-ack':
      checkRun(frame, c, frame.opId);
      checkOp(frame, c.stdin(frame.opId));
      break;
    case 'pty:session-resize-ack':
      checkOp(frame, c.sessionResize(frame.opId));
      break;
    case 'pty:close-ack':
      checkOp(frame, c.close(frame.opId));
      break;
    case 'pty:complete-result':
      checkOp(frame, c.complete(frame.opId));
      break;
  }
}
