/**
 * `kind: 'tty-keys'` (ADR-0619): typed keys against a real terminal. Node runs
 * under an OS PTY; rifty runs the real `TerminalLineDiscipline` in front of the
 * real runtime process. The program writes {@link TTY_STEP_MARKER} + `\n`
 * whenever it is ready for the next write; each write is one `ttyKeys`
 * entry, so chunking is causal, never timed. The compared output is the whole
 * terminal transcript (echo + program output) without markers.
 */
import type { NodeProcess } from '@riftydev/runtime-js/builtins/process';
import { TerminalLineDiscipline } from '@riftydev/shell';
import type { ParityCase } from './types.ts';

export const TTY_STEP_MARKER = '__RIFTY_TTY_STEP__';

/** Markers (each written as `marker\n`) removed; the PTY's ONLCR (`\r\n` for `\n`) folded back. */
export function ttyKeysTranscript(raw: string): string {
  return raw.replace(/\r\n/gu, '\n').replaceAll(`${TTY_STEP_MARKER}\n`, '');
}

/** Writes key `i` after the program's `i+1`-th marker. */
export function ttyKeyDriver(
  keys: readonly string[],
  write: (key: string) => void,
): (output: string) => void {
  let seen = '';
  let sent = 0;
  return (output) => {
    seen += output;
    const markers = seen.split(TTY_STEP_MARKER).length - 1;
    while (sent < Math.min(markers, keys.length)) write(keys[sent++] as string);
  };
}

const STEP_FRAME = 'rifty:parity-tty-step';

/** The process-mode kinds that run the rifty program on a terminal. */
export function isTtyCase(testCase: ParityCase): boolean {
  return testCase.kind === 'tty-resize' || testCase.kind === 'tty-keys';
}

/**
 * `globalThis.__riftyTtyResize(cols, rows)`: one-axis resizes as `stty` gives,
 * a two-axis change as two SIGWINCHes (ADR-0338).
 */
export function installTtyResizeGlobal(ttyProcess: NodeProcess, ipc: MessagePort): void {
  let ttyCols = 80;
  let ttyRows = 24;
  const postTtyResize = (cols: number, rows: number): void => {
    ipc.postMessage({ kind: 'ipc:tty-resize', cols, rows });
  };
  Object.defineProperty(globalThis, '__riftyTtyResize', {
    value: (cols: number, rows: number): void => {
      const colsChanged = cols !== ttyCols;
      const rowsChanged = rows !== ttyRows;
      if (!colsChanged && !rowsChanged) return;
      if (colsChanged && rowsChanged) {
        ttyProcess.once('SIGWINCH', () => {
          ttyRows = rows;
          postTtyResize(cols, rows);
        });
        ttyCols = cols;
        postTtyResize(cols, ttyRows);
        return;
      }
      if (colsChanged) ttyCols = cols;
      else ttyRows = rows;
      postTtyResize(ttyCols, ttyRows);
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
}

/**
 * rifty side: keys enter the discipline, its reads feed the process's stdin port,
 * its echo joins the process's stdout port in order, `control:tty-mode` sets its
 * mode. The caller hands every program stdout write to `noteProgramOutput`.
 * A key waits behind a step frame sent down the process's own control port, so
 * every mode frame the program sent before its marker applies first — Node's
 * `setRawMode` ioctl is synchronous.
 */
export function attachRiftyTtyKeys(
  keys: readonly string[],
  channels: {
    readonly stdin: MessageChannel;
    readonly ipc: MessageChannel;
    readonly stdout: MessageChannel;
  },
  /**
   * The case ends with INTR. Node dies of SIGINT there; the in-process program cannot,
   * so it goes silent (`killed`: its later output is dropped), then EOF winds it down.
   */
  endsByInterrupt?: true,
): {
  readonly killed: () => boolean;
  readonly noteProgramOutput: (bytes: Uint8Array) => void;
  readonly assertClean: () => void;
  readonly dispose: () => void;
} {
  const failures: Error[] = [];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const tty = new TerminalLineDiscipline({
    echo: (text) => channels.stdout.port1.postMessage(encoder.encode(text)),
    interrupt: () => {
      if (endsByInterrupt && queued.length === 0 && sent === keys.length) {
        killed = true;
        queueMicrotask(() => tty.end(() => {}));
      } else failures.push(new Error('tty-keys parity cannot deliver SIGINT in-process'));
    },
    refuse: (message) => failures.push(new Error(message)),
  });
  const queued: string[] = [];
  let sent = 0;
  let killed = false;
  const drive = ttyKeyDriver(keys, (key) => {
    sent++;
    queued.push(key);
    channels.ipc.port1.postMessage({ kind: STEP_FRAME });
  });
  const onControl = (event: MessageEvent): void => {
    const frame = event.data as { kind?: unknown; raw?: unknown } | null;
    if (frame?.kind === 'control:tty-mode' && typeof frame.raw === 'boolean') tty.setRaw(frame.raw);
    if (frame?.kind === STEP_FRAME) tty.write(encoder.encode(queued.shift() ?? ''), () => {});
  };
  channels.ipc.port2.addEventListener('message', onControl);
  channels.ipc.port2.start();
  let stopped = false;
  void (async () => {
    while (!stopped) {
      const chunk = await tty.read().catch(() => null);
      if (stopped) return;
      if (chunk === null) {
        channels.stdin.port2.postMessage({ kind: 'stdin:eof' });
        return;
      }
      channels.stdin.port2.postMessage(chunk);
    }
  })();
  return {
    killed: () => killed,
    noteProgramOutput(bytes) {
      const text = decoder.decode(bytes, { stream: true });
      tty.noteOutput(text);
      drive(text);
    },
    assertClean() {
      if (failures.length > 0) throw new AggregateError(failures, 'tty-keys parity fault');
    },
    dispose() {
      stopped = true;
      tty.abort(new Error('tty-keys parity case ended'));
      channels.ipc.port2.removeEventListener('message', onControl);
    },
  };
}
