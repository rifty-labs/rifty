import { Shell, type ShellCommand } from '@riftydev/shell';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlaygroundTerminalUi } from '../../apps/playground/src/adapters/playground-terminal-ui.ts';
import { RiftyTerminal } from '../../packages/terminal/src/terminal.ts';
import { createPtyClient } from '../../packages/workbench/src/glue/pty-client.ts';
import type { PageToOwnerFrame } from '../../packages/workbench/src/glue/pty-protocol.ts';
import { createNodeCliProjectRuntime } from '../../packages/workbench/src/workbench/node-project-runtime.ts';
import {
  inspectOwnerPtyFrame,
  inspectPagePtyFrame,
} from '../../packages/workbench/src/workbench/owner-protocol-pty.ts';
import { createUnusedProjectContent } from '../../packages/workbench/src/workbench/project-content.test-fixture.ts';
import { createProjectSession } from '../../packages/workbench/src/workbench/project-session.ts';
import { createProjectTerminal } from '../../packages/workbench/src/workbench/project-terminal.ts';
import { createPtyServer } from '../../packages/workbench/src/workers/pty-server.ts';

// xterm's fit addon reads `self` at load; the widget is driven without a DOM (never mounted).
vi.mock('../../packages/terminal/node_modules/@xterm/addon-fit/lib/addon-fit.js', () => ({
  FitAddon: class {
    activate(): void {}
    dispose(): void {}
    fit(): void {}
  },
}));

// Typeahead: what a user typed during a run and no program read is the next prompt's input
// (ADR-0619). bash 5 under a Linux PTY, Node 24.16.0:
// rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt (rows named per test).

/** One playground tab over the real widget, UI, ProjectTerminal, PTY client and server. */
function tab(ackTimeoutMs?: number) {
  let release = (): void => {};
  /** A program that does not read: holds the run until released or interrupted. */
  const hold: ShellCommand = async (_args, ctx) => {
    ctx.stdout.write('held\n');
    await new Promise<void>((resolve) => {
      release = resolve;
      ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    return 0;
  };
  /** `hold` in raw mode (a raw program that does not read). */
  const holdRaw: ShellCommand = async (args, ctx) => {
    ctx.terminalInput?.setRaw(true);
    return hold(args, ctx);
  };
  /** Reads one chunk of its stdin (`node ask.js` of the readings). */
  const ask: ShellCommand = async (_args, ctx) => {
    ctx.stdout.write('asking\n');
    const chunk = await ctx.stdin.read();
    ctx.stdout.write(`ask got ${JSON.stringify(chunk && new TextDecoder().decode(chunk))}\n`);
    return 0;
  };
  const ownerFrames: string[] = [];
  const server = createPtyServer({
    send: (frame) => {
      ownerFrames.push(frame.type);
      client.onFrame(inspectOwnerPtyFrame(structuredClone(frame)));
    },
    makeShell: () => {
      const execSh = () => Promise.reject(new Error('no sh process in this test'));
      const shell = new Shell({ cwd: '/', env: {}, execSh });
      shell.registerCommand('hold', hold);
      shell.registerCommand('hold-raw', holdRaw);
      shell.registerCommand('ask', ask);
      return shell;
    },
  });
  // Page → owner frames of the `holding` types wait here: keys (or the drain marker) in flight.
  let holding: readonly string[] = [];
  const held: PageToOwnerFrame[] = [];
  const deliver = (frame: PageToOwnerFrame) => {
    const handled = server.handleFrame(inspectPagePtyFrame(structuredClone(frame)));
    if (handled) void handled;
  };
  const client = createPtyClient({
    ...(ackTimeoutMs === undefined ? {} : { ackTimeoutMs }),
    send: (frame) => (holding.includes(frame.type) ? held.push(frame) : deliver(frame)),
  });
  const terminal = createProjectTerminal({
    id: 'typeahead',
    port: { ...client, closed: new Promise<never>(() => {}), isAlive: () => true },
    initialState: { cwd: '/', env: {} },
  });
  let output = '';
  terminal.attach((chunk) => {
    output += chunk;
  });
  const session = createProjectSession({
    content: createUnusedProjectContent('terminal-typeahead'),
    runtime: createNodeCliProjectRuntime({ terminal, entryPath: '/main.cjs', args: [] }),
    terminal,
    createTerminal: () => {
      throw new Error('this row opens no further terminal');
    },
  });
  const ui = createPlaygroundTerminalUi(session);
  const { id } = ui.createSession('typeahead', terminal);
  let editor = '';
  const submitted: string[] = [];
  const writes: Promise<void>[] = [];
  // The playground's wiring (TerminalPanel → playground-app): the typed line's run reads the tab.
  const widget = new RiftyTerminal({
    onInput: (line, typeahead) => {
      submitted.push(line);
      // playground-app prints a failed line's error and returns 1.
      return ui
        .runLine(id, line, { cols: 80, rows: 24, stdinIsTTY: true, typeahead })
        .catch(() => 1);
    },
    onRawInput: (data) => {
      const written = ui.write(id, data);
      written.catch(() => {});
      writes.push(written);
    },
    onSignal: () => void ui.stop(id),
    onEditStateChange: (state) => {
      editor = state.line;
    },
  });
  /** Keys as a browser delivers them: each its own task. */
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await widget.handleInput(key);
    }
  };
  /** Starts `line` at the prompt once its program printed `marker`; `entered`: its prompt returned. */
  const start = async (line: string, marker = 'held\n') => {
    await type(line);
    const entered = widget.handleInput('\r');
    await until(() => output.includes(marker));
    return { entered };
  };
  const until = async (seen: () => boolean) => {
    while (!seen()) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  /** Types `echo END⏎` and waits for it: every line typed before it has run (or never will). */
  const settled = async () => {
    await type('echo END', '\r');
    await until(() => /^END$/mu.test(output));
  };
  /** Output lines of the `echo` runs, in order (the echo of a typed line starts `echo `). */
  const ran = () => output.split('\n').filter((line) => /^[A-Z0-9]+$/u.test(line));
  return {
    settled,
    ran,
    ui,
    id,
    widget,
    type,
    start,
    until,
    release: () => release(),
    hold: (...types: PageToOwnerFrame['type'][]) => {
      holding = types.length === 0 ? ['pty:stdin'] : types;
    },
    flush: () => {
      holding = [];
      for (const frame of held.splice(0)) deliver(frame);
    },
    heldFrames: () => held.length,
    /** The owner ended the foreground run (its `pty:exit` sent). */
    exited: () => until(() => ownerFrames.includes('pty:exit')),
    output: () => output,
    editor: () => editor,
    submitted: () => submitted,
    writes: () => writes,
  };
}

describe('typeahead reaches the next prompt, as bash under a PTY', () => {
  beforeEach(() => resetSyncMirror());

  it('a line typed during a run runs at the next prompt (line)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo TYPED', '\r');
    t.release();
    await entered;
    await t.settled();
    // Echoed while the run held the terminal, then run by the prompt.
    expect(t.output()).toMatch(/^held\necho TYPED\r\nTYPED\n/u);
    expect(t.ran()).toEqual(['TYPED', 'END']);
  });

  it('two lines run in order at two prompts (prompt-two-lines)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo ONE', '\r', 'echo TWO', '\r');
    t.release();
    await entered;
    await t.settled();
    expect(t.output()).toMatch(/^held\necho ONE\r\necho TWO\r\nONE\nTWO\n/u);
    expect(t.ran()).toEqual(['ONE', 'TWO', 'END']);
  });

  it("a partial line is the next prompt's editable line (prompt-partial)", async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo PA');
    t.release();
    await entered;
    await t.until(() => t.editor() === 'echo PA');
    await t.type('RT', '\r');
    await t.until(() => t.output().includes('PART\n'));
    expect(t.output()).toBe('held\necho PAPART\n');
  });

  it('^C flushes the line typed before it (prompt-line-then-^C)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo X', '\r', '\x03');
    await entered;
    await t.type('echo AFTER', '\r');
    await t.until(() => t.output().includes('AFTER\n'));
    // `echo X` never ran (the prompt's own newline is not run output).
    expect(t.output()).toBe('held\necho X\r\n^CAFTER\n');
  });

  it('a line typed after ^C runs at the next prompt (prompt-^C-then-line)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('\x03echo Y\r'); // one chunk: the line reaches the run's terminal after its INTR
    await entered;
    await t.until(() => t.output().includes('Y\n'));
    // Echoed by the run's terminal, then run by the prompt.
    expect(t.output()).toBe('held\n^Cecho Y\r\nY\n');
  });
});

describe('typeahead faults (concurrency)', () => {
  beforeEach(() => resetSyncMirror());

  it('a key in flight when the run ends follows the owner-held input to the prompt', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo ONE', '\r');
    t.hold();
    await t.type('echo TWO\r'); // one frame, not yet at the owner
    expect(t.heldFrames()).toBe(1);
    t.release();
    await t.exited(); // the owner ended the run before the frame arrives
    t.flush(); // the ended run's terminal takes it: echoed, cooked, ahead of the drain marker
    await entered;
    await t.settled();
    expect(t.output()).toMatch(/^held\necho ONE\r\necho TWO\r\nONE\nTWO\n/u);
    expect(t.ran()).toEqual(['ONE', 'TWO', 'END']);
  });

  it('a kill of the foreground run hands keys still in transit to the prompt (kill-fg)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo K1', '\r');
    t.hold();
    await t.type('echo K2\r', 'echo K3\r'); // one frame in flight, one queued behind its ack
    void t.ui.stop(t.id);
    await t.exited();
    t.flush();
    await entered;
    await t.settled();
    expect(t.ran()).toEqual(['K1', 'K2', 'K3', 'END']);
    // Handed on, not lost: every write the run left settles as accepted.
    const settled = await Promise.all(t.writes().map((write) => write.then(() => 'ok')));
    expect(settled.every((status) => status === 'ok')).toBe(true);
  });

  it('keys typed between a Stop and the exit reach the next prompt (kill-fg)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    t.hold('pty:signal');
    void t.ui.stop(t.id);
    await t.type('echo S', '\r'); // the run is stopping: a kill does not flush the terminal
    t.flush();
    await entered;
    await t.settled();
    expect(t.ran()).toEqual(['S', 'END']);
  });

  it('the line run from typeahead gets the rest as typed input (two-lines-2nd-read)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('ask', '\r', 'hello', '\r');
    t.release();
    await entered;
    await t.until(() => t.output().includes('ask got'));
    // The rest is not echoed again: n_tty echoed it when typed.
    expect(t.output()).toBe('held\nask\r\nhello\r\nasking\nask got "hello\\n"\n');
  });

  it('the rest after a run line is one line to its reader (line-then-partial)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('ask', '\r', 'hel');
    t.release();
    await entered;
    await t.until(() => t.output().includes('ask got'));
    expect(t.output()).toBe('held\nask\r\nhelasking\nask got "hel"\n');
  });

  it('a ^C in transit when the run ends flushes the line typed before it (^C-after-end)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo OLD', '\r');
    t.hold();
    await t.type('\x03', 'echo NEW', '\r'); // ^C in flight, the rest queued behind its ack
    t.release();
    await t.exited();
    t.flush(); // the ended run's terminal: INTR flushes OLD, echoes ^C
    await entered;
    await t.settled();
    expect(t.output()).toMatch(/^held\necho OLD\r\n\^Cecho NEW\r\nNEW\n/u);
    expect(t.ran()).toEqual(['NEW', 'END']);
  });

  it('a write acked in the turn the run ends lets the queued one follow (ack + exit, one turn)', async () => {
    const t = tab();
    const { entered } = await t.start('hold-raw');
    // Past the discipline's input bound: its ack waits for the run's end, then comes with the exit.
    await t.type('\0'.repeat(70_000), 'echo TWO\r');
    t.release();
    await entered;
    await t.settled();
    expect(t.ran()).toEqual(['TWO', 'END']);
  });

  it('a ^D in transit when the run ends is EOF to the line before it (line-then-^D)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('ask', '\r');
    t.hold();
    await t.type('\x04'); // in flight: the ended run's terminal cooks it into an EOF mark
    t.release();
    await t.exited();
    t.flush();
    await entered;
    await t.until(() => t.output().includes('ask got'));
    expect(t.output()).toBe('held\nask\r\nasking\nask got null\n');
  });

  it('a write past its ack deadline reaches the prompt once (ack-timeout)', async () => {
    const t = tab(50); // the page's stdin ack deadline (default 60 s)
    const { entered } = await t.start('hold-raw');
    // Past the input bound: the ack waits for a reader, the deadline rejects the write; the owner
    // still holds its bytes, the only account of them.
    await t.type('y'.repeat(70_000));
    await Promise.allSettled(t.writes());
    t.release();
    await entered;
    await t.until(() => t.editor().length > 0);
    expect(t.editor()).toBe('y'.repeat(70_000));
  });

  it('a hang-up while the drain marker is in flight drops the input: nothing runs', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo GONE', '\r');
    t.hold('pty:drain');
    t.release();
    await t.until(() => t.heldFrames() === 1);
    await t.ui.closeSession(t.id);
    t.flush();
    await entered.catch(() => {});
    expect(t.submitted()).toEqual(['hold']);
    expect(t.editor()).toBe('');
  });

  it('a ^D after a typed line is EOF to that line (line-then-^D)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('ask', '\r', '\x04');
    t.release();
    await entered;
    await t.until(() => t.output().includes('ask got'));
    expect(t.output()).toBe('held\nask\r\nasking\nask got null\n');
  });

  it('a line that fails to parse leaves the lines after it to the next prompt (syntax-then-line)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo >', '\r', 'echo NEXT', '\r');
    t.release();
    await entered;
    await t.settled();
    expect(t.ran()).toEqual(['NEXT', 'END']);
  });

  it('closing the tab with a key in transit drops it: nothing runs', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    t.hold();
    await t.type('echo GONE\r'); // one frame, not yet at the owner
    await t.ui.closeSession(t.id);
    await entered.catch(() => {});
    t.flush();
    await Promise.allSettled(t.writes()); // the late frame answered
    expect(t.submitted()).toEqual(['hold']);
    expect(t.editor()).toBe('');
  });

  it('closing the tab with typeahead pending drops it: nothing runs', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo GONE', '\r');
    await t.ui.closeSession(t.id);
    await entered.catch(() => {});
    // The hang-up ends the run with no input to hand: the prompt neither runs nor holds it.
    expect(t.output()).toBe('held\necho GONE\r\n');
    expect(t.editor()).toBe('');
    expect(t.submitted()).toEqual(['hold']);
  });
});
