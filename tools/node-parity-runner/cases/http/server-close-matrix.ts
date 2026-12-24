/**
 * The server close matrix: does `server.close()` finish? Every state of the upload × every state of
 * the answer × how the client reads it × who leaves × keep-alive × one or two processes × a throwing `'close'` listener ×
 * `close()` before the answer or after. Cells are generated from the axes, not picked: an axis point
 * that is no cell says why in {@link excluded}. A cell is one server and one request; it reads
 * whether `close()` finished and what the client got.
 *
 * In Node a server holds its process exactly until its `'close'`, so "the process ends" is read
 * once per process: when every cell has closed, nothing holds it (`server-close-matrix.realm.ts`).
 */

/** What the client sends, and whether it is all of it. */
export const UPLOADS = ['no-body', 'small', 'large', 'half'] as const;
/** What the program does with it. `pipeline`: into a Writable whose first write fails. */
export const READERS = ['reads', 'pauses', 'ignores', 'pipeline'] as const;
/** When it answers. `at-data`: the first chunk, or the failed pipeline's callback. */
export const MOMENTS = ['at-request', 'at-data', 'at-end'] as const;
/**
 * How it answers. `-open`: the head goes out, `end()` never comes; `length`: with the whole body its
 * `Content-Length` says. `big`: 1 MiB in one `end()`; `big-parts`: in writes that wait for `'drain'`.
 */
export const ANSWERS = [
  'none',
  'head-open',
  'part-open',
  'whole',
  'length-open',
  'length-0-open',
  'big',
  'big-parts',
  '204',
  '204-open',
  '205',
  '304',
  '304-open',
  'HEAD',
  'HEAD-open',
  'destroy',
  'part+destroy',
  'whole+req.destroy',
] as const;
/** A `net.Server`'s: raw bytes on the socket. `length-split`: in two writes, the first ends as chunks do.
 * `chunked-open`: its last CRLF comes apart. */
export const RAW_ANSWERS = [
  'none',
  'part-open',
  'length-open',
  'length-split',
  'chunked-open',
  '204-open',
  'whole',
  'end',
  'destroy',
] as const;
/** How the client takes the answer. `never`: a `'response'` listener that does not read. */
export const CLIENTS = ['reads', 'slowly', 'never'] as const;
/** 1 MiB. */
export const isBig = (cell: Pick<Cell, 'answer'>): boolean => cell.answer.startsWith('big');
/** Who ends the connection after the answer. `agent`: the client's `agent.destroy()`. */
export const LEAVERS = ['nobody', 'client', 'agent', 'killed-client', 'server'] as const;

export interface Cell {
  readonly id: string;
  readonly server: 'http' | 'net';
  readonly upload: (typeof UPLOADS)[number];
  readonly reader: (typeof READERS)[number];
  readonly moment: (typeof MOMENTS)[number];
  readonly answer: (typeof ANSWERS)[number] | (typeof RAW_ANSWERS)[number];
  readonly client: (typeof CLIENTS)[number];
  readonly leaver: (typeof LEAVERS)[number];
  readonly keepAlive: boolean;
  /** The client is another process. */
  readonly two: boolean;
  /** Every `'close'` listener (socket, request, response) throws. */
  readonly throws: boolean;
  /** `server.close()` right before the answer, not after the leaver. */
  readonly closeFirst: boolean;
}

/** Axis points that are no cell, and why. */
export function excluded(c: Omit<Cell, 'id'>): string | null {
  const bodyless = c.upload === 'no-body';
  const big = isBig(c);
  if (bodyless && (c.reader !== 'reads' || (c.moment !== 'at-request' && c.server === 'http')))
    return 'no body: nothing to read, pause or wait for';
  if (c.moment === 'at-data' && c.reader === 'ignores') return 'nobody reads: no first chunk';
  if (c.moment === 'at-end' && (c.reader !== 'reads' || c.upload === 'half'))
    return 'the upload never ends for the program';
  if (c.answer === 'none' && c.moment !== 'at-request') return 'no answer has no moment';
  if (/^(304|HEAD)/.test(c.answer) && !bodyless)
    return 'an answer to GET or HEAD; with an upload 204 is the bodyless one';
  if (c.leaver === 'killed-client' && !c.two) return 'the only process there is';
  if (c.server === 'net') {
    if (c.reader === 'pauses' || c.reader === 'pipeline' || c.moment === 'at-end')
      return 'a raw socket: read or not; its server answers at once or at the first bytes';
    if (c.closeFirst) return 'the same close() as http.Server';
  }
  if (c.throws && (c.upload === 'large' || c.reader === 'pipeline' || c.closeFirst))
    return 'a throw meets how a connection ends, not how much was sent';
  if (/^(length|205|chunked)/.test(c.answer) || (c.server === 'net' && c.answer === '204-open'))
    if (c.throws || c.upload === 'large' || c.reader === 'pipeline' || c.reader === 'pauses')
      return 'where an answer ends by its head meets whether the upload is over';
  if (c.client !== 'reads' && !big && (c.client === 'slowly' || c.answer !== 'whole'))
    return 'a short answer is read or not';
  if (big || c.client !== 'reads') {
    if (c.server === 'net') return 'its reply goes out whole when its socket ends';
    if (c.reader !== 'reads' || c.upload === 'large' || c.moment === 'at-data' || c.throws)
      return 'how an answer is read meets whether the upload is over, not how it was read';
    if (c.leaver === 'agent' || c.leaver === 'server') return 'who reads is there or has left';
  }
  if (c.closeFirst && c.leaver !== 'nobody' && c.leaver !== 'client')
    return 'close() first: a client that stays and one that leaves';
  return null;
}

export function matrixCells(): Cell[] {
  const cells: Cell[] = [];
  const flags = [false, true];
  for (const server of ['http', 'net'] as const)
    for (const upload of UPLOADS)
      for (const reader of READERS)
        for (const moment of MOMENTS)
          for (const answer of server === 'http' ? ANSWERS : RAW_ANSWERS)
            for (const client of CLIENTS)
              for (const leaver of LEAVERS)
                for (const keepAlive of flags)
                  for (const two of flags)
                    for (const throws of flags)
                      for (const closeFirst of flags) {
                        const c = {
                          server,
                          upload,
                          reader,
                          moment,
                          answer,
                          client,
                          leaver,
                          keepAlive,
                          two,
                          throws,
                          closeFirst,
                        };
                        if (excluded(c) !== null) continue;
                        const id = [
                          `${server}/${upload}-${reader}/${moment}/${answer}/${leaver}`,
                          keepAlive ? 'keep-alive' : 'close',
                          two ? 'two' : 'one',
                          ...(client === 'reads' ? [] : [client]),
                          ...(throws ? ['throws'] : []),
                          ...(closeFirst ? ['close-first'] : []),
                        ].join('/');
                        cells.push({ id, ...c });
                      }
  return cells;
}

export interface Outcome {
  /** ms from `server.close()` to its callback; `null`: not within {@link HANGS_MS}. */
  readonly closed: number | null;
  /** What the client got, until it left; how many bytes at its end. */
  readonly client: string;
  /** The program never got the request, or the server's parser failed before the answer ended. */
  readonly disturbed: boolean;
  /** The program could not do it: a refusal by name. */
  readonly refused?: string;
}

/** Node's keep-alive timeout (5 s and a 1 s buffer) ends its slowest cells. */
export const HANGS_MS = 9_000;
