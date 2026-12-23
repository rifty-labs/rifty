/**
 * What a client got where rifty's answer is not Node's (compat `http.md`), by rule: each names why.
 * `close()` has no list: it never hangs where Node's finishes.
 */
import type { Cell } from './server-close-matrix.ts';

export interface Declared {
  readonly why: string;
  readonly applies: (cell: Cell, node: string, rifty: string) => boolean;
}

/** The connection ended: which code, how often, and what was read before it is heard, is the transport's. */
export const LOST = 'lost';

export function clientText(log: string): string {
  return log.replace(/(ECONNRESET|EPIPE)( (data|ECONNRESET|EPIPE))*/, LOST);
}

/** What came before the end. */
const received = (text: string): string => text.replace(new RegExp(` ?${LOST}$`), '');

export const DECLARED: readonly Declared[] = [
  {
    why: 'a request of another process reaches its server when its body is whole: no answer before',
    applies: (cell, _node, rifty) => cell.two && cell.upload === 'half' && received(rifty) === '',
  },
  {
    why: 'a connection another process ends without an answer is a 502 of the bridge',
    applies: (cell, node, rifty) =>
      cell.two && /^502 data end/.test(rifty) && (node === LOST || cell.server === 'net'),
  },
  {
    why: "a net.Server's raw reply is sent when its socket ends (backlog net/net-framed-reply-framing)",
    applies: (cell, _node, rifty) =>
      cell.server === 'net' && cell.answer === 'part-open' && received(rifty) === '',
  },
  {
    why: 'a chunked raw reply keeps its chunk framing (backlog net/net-framed-reply-framing)',
    applies: (cell, node, rifty) =>
      cell.server === 'net' &&
      cell.answer === 'chunked-open' &&
      node.startsWith('200 data end 5') &&
      rifty.startsWith('200 data end 15'),
  },
  {
    why: 'Node resets a client that still sends to a closed connection, before its answer or after',
    applies: (cell, node, rifty) =>
      cell.upload !== 'no-body' &&
      (received(node) === received(rifty) ||
        (node.endsWith(LOST) && received(rifty).startsWith(received(node))) ||
        received(node) === ''),
  },
  {
    why: 'who leaves cuts the log: what is still in it, the loss or the end, is a race',
    applies: (cell, node, rifty) =>
      cell.leaver !== 'nobody' && received(rifty).startsWith(received(node)),
  },
];
