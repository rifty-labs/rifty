import type { ParityCase } from '../../src/types.ts';

/**
 * A TTY `process.stdin`'s members, Node's own and `tty.ReadStream` / `net.Socket` prototype
 * names (rifty-npm-pnpm-research/terminal-tty/r5-fix/surface-node.txt): each present with
 * Node's kind, or a loud `NotImplementedError` by name (ADR-0619) — bar the two declared in
 * `ABSENT`.
 */
export const TTY_STDIN_NAMES = [
  '_bytesDispatched',
  '_closeAfterHandlingError',
  '_connecting',
  '_destroy',
  '_events',
  '_eventsCount',
  '_final',
  '_getpeername',
  '_getsockname',
  '_hadError',
  '_handle',
  '_host',
  '_maxListeners',
  '_onTimeout',
  '_parent',
  '_pendingData',
  '_pendingEncoding',
  '_read',
  '_readableState',
  '_reset',
  '_server',
  '_sockname',
  '_unrefTimer',
  '_writableState',
  '_write',
  '_writeGeneric',
  '_writev',
  'address',
  'allowHalfOpen',
  'bufferSize',
  'bytesRead',
  'bytesWritten',
  'connect',
  'connecting',
  'destroySoon',
  'end',
  'fd',
  'getTypeOfService',
  'isRaw',
  'isTTY',
  'localAddress',
  'localFamily',
  'localPort',
  'pause',
  'pending',
  'read',
  'readyState',
  'ref',
  'remoteAddress',
  'remoteFamily',
  'remotePort',
  'resetAndDestroy',
  'resume',
  'server',
  'setKeepAlive',
  'setNoDelay',
  'setRawMode',
  'setTimeout',
  'setTypeOfService',
  'unref',
];

/**
 * Declared exceptions, not loud: no `_final`, `stream.Duplex`'s `_writev` (null). A Writable calls
 * each when present (`end()`, a corked batch): a throwing one would break writes that work.
 */
const ABSENT: Readonly<Record<string, string>> = { _final: 'missing', _writev: 'object' };
/** Node's data members and accessors rifty lacks: loud (`tty-classes.ts`, compat process.md). */
const LOUD = [
  '_bytesDispatched',
  '_closeAfterHandlingError',
  '_connecting',
  '_hadError',
  '_handle',
  '_host',
  '_parent',
  '_pendingData',
  '_pendingEncoding',
  '_server',
  '_sockname',
  'bufferSize',
  'bytesRead',
  'bytesWritten',
  'connecting',
  'localAddress',
  'localFamily',
  'localPort',
  'pending',
  'readyState',
  'remoteAddress',
  'remoteFamily',
  'remotePort',
  'server',
];

const c: ParityCase = {
  kind: 'tty-keys',
  ttyKeys: [],
  nodeDeclared: (stdout) =>
    stdout.replace(/^(\S+) (\S+)$/gmu, (line, name: string) =>
      LOUD.includes(name)
        ? `${name} throws tty.ReadStream.${name}`
        : name in ABSENT
          ? `${name} ${ABSENT[name]}`
          : line,
    ),
  code: `
    const stdin = process.stdin;
    for (const name of ${JSON.stringify(TTY_STDIN_NAMES)}) {
      let kind;
      try {
        kind = name in stdin ? typeof stdin[name] : 'missing';
      } catch (e) {
        kind = 'throws ' + (e.feature ?? e.code ?? e.message);
      }
      console.log(name, kind);
    }
  `,
};

export default c;
