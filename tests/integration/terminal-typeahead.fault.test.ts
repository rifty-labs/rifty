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
  /** Reads one chunk of its stdin (`node ask.js` of the readings). */
  /** `hold` in raw mode (a raw program that does not read). */
  const holdRaw: ShellCommand = async (args, ctx) => {
    ctx.terminalInput?.setRaw(true);
    return hold(args, ctx);
  };
  const ask: ShellCommand = async (_args, ctx) => {
    ctx.stdout.write('asking\n');
    const chunk = await ctx.stdin.read();
    ctx.stdout.write(`ask got ${JSON.stringify(chunk && new TextDecoder().decode(chunk))}\n`);
    return 0;
  };
  const server = createPtyServer({
    send: (frame) => client.onFrame(inspectOwnerPtyFrame(structuredClone(frame))),
    makeShell: () => {
      const execSh = () => Promise.reject(new Error('no sh process in this test'));
      const shell = new Shell({ cwd: '/', env: {}, execSh });
      shell.registerCommand('hold', hold);
      shell.registerCommand('hold-raw', holdRaw);
      shell.registerCommand('ask', ask);
      return shell;
    },
  });
  // Page → owner `pty:stdin` frames wait here while `holding`: keys in flight.
  let holding = false;
  const held: PageToOwnerFrame[] = [];
  const deliver = (frame: PageToOwnerFrame) => {
    const handled = server.handleFrame(inspectPagePtyFrame(structuredClone(frame)));
    if (handled) void handled;
  };
  const client = createPtyClient({
    ...(ackTimeoutMs === undefined ? {} : { ackTimeoutMs }),
    send: (frame) => (holding && frame.type === 'pty:stdin' ? held.push(frame) : deliver(frame)),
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
    hold: () => {
      holding = true;
    },
    flush: () => {
      holding = false;
      for (const frame of held.splice(0)) deliver(frame);
    },
    heldFrames: () => held.length,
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
    t.release(); // the owner ends the run before the frame arrives
    await entered;
    t.flush(); // the late frame: the run is gone, the owner refuses it
    await t.settled();
    expect(t.ran()).toEqual(['ONE', 'TWO', 'END']);
  });

  // Declared: bash's next prompt runs keys a kill left (kill-fg, term-fg: a kill does not flush the
  // tty); a stopped run hands nothing, as main: owner-held lines and writes in transit are dropped.
  it('a Stop of the foreground run drops its typeahead, as main (kill-fg, declared)', async () => {
    const t = tab();
    const { entered } = await t.start('hold');
    await t.type('echo K1', '\r');
    t.hold();
    await t.type('echo K2\r', 'echo K3\r'); // one frame in flight, one queued behind its ack
    await t.ui.stop(t.id);
    await entered;
    t.flush();
    await t.settled();
    expect(t.ran()).toEqual(['END']);
    // As main: Stop rejects the writes it left pending.
    const fates = await Promise.all(
      t.writes().map((write) =>
        write.then(
          () => 'ok',
          () => 'rejected',
        ),
      ),
    );
    expect(fates.slice(-2)).toEqual(['rejected', 'rejected']);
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
    await entered;
    t.flush();
    await t.settled();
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

  // The page cannot say what was typed after a write whose fate is unknown (its ack deadline
  // passed: the owner may hold it): the run hands nothing, as main dropped all typeahead.
  it('a write past its ack deadline drops the typeahead: nothing runs (ack-timeout, declared)', async () => {
    const t = tab(50); // the page's stdin ack deadline (default 60 s)
    const { entered } = await t.start('hold');
    // Past the input bound: the ack waits for a reader, the deadline rejects the write; the ^C and
    // the line behind it never reach the owner.
    await t.type('echo PASTE\r'.repeat(7_000), '\x03', 'echo NEXT', '\r');
    await Promise.allSettled(t.writes());
    t.release();
    await entered;
    await t.settled();
    expect(t.ran()).toEqual(['END']);
    expect(t.submitted()).toEqual(['hold', 'echo END']);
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
