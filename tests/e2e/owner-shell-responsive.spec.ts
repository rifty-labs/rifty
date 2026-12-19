import { expect, test } from '@playwright/test';
import {
  bootShell,
  expectTerminalContains,
  openShellTerminal,
  runTerminalLine,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';

/**
 * SESSION-CONCURRENCY + child-kill e2e for the supervised-child-CLI model
 * (ADR-0150), chromium/COI only.
 *
 * Each shell-resolved `.bin` CLI runs in a SUPERVISED CHILD worker that
 * reads the owner filesystem over `fs.*` sync-RPC; the owner stays a free async
 * SUPERVISOR. `owner-shell-cowsay.spec.ts` already proves a child runs + draws.
 * This proves the supervisor serves MANY children at once and can KILL one:
 *
 *   - One shell runs a node child blocked reading its terminal stdin — a
 *     long-lived child that holds its session, never returning a prompt.
 *     (Not bare `cowsay`: its get-stdin returns '' on a TTY and it prints usage,
 *     as Node under a PTY does — ADR-0619, terminal-tty/review/cowsay.)
 *   - A sibling idle shell on the SAME owner runs `cowsay hi` and DRAWS `< hi >`
 *     WHILE the first child is still blocked. The owner served
 *     two concurrent children and stayed responsive (load-bearing assertion).
 *   - Ctrl-C on the blocked shell kills its child (shell resolves exit 130);
 *     the session recovers — a fresh `echo alive` then runs and prints `alive`.
 *
 * NOT covered here (HONEST): a CPU-bound RED→GREEN proving the owner thread is
 * not stalled by a CPU-heavy child. No CPU-hog bin ships in the default
 * template, and bare `node <script>` is not runnable from the shell (commands
 * resolve only via `node_modules/.bin`), so we do not fake one. The
 * architectural non-stall property (children are workers, owner never runs bin
 * code) is recorded in ADR-0150.
 *
 * Requires cross-origin isolation (owner is SAB-IPC-gated, no PAGE fallback);
 * the e2e harness serves COOP/COEP. Chromium-only, matching the other COI specs.
 */
// Its stdin `end` and `exit` listeners print: Node under a PTY dies of the ^C without running
// either (terminal-tty/r5-fix/intr-death.txt: transcript `BLOCKED\r\n^C`, killed by SIGINT).
// Markers are joined at run time, so the echoed command line never spells one.
const BLOCKED_LINE = `node -e 'process.stdin.on("data",()=>{});process.stdin.on("end",()=>console.log("STDIN"+"_END"));process.on("exit",()=>console.log("EXIT"+"_RAN"));console.log("LISTEN"+"ING")'`;

test.describe('owner supervisor serves concurrent child CLIs + Ctrl-C kills a child (supervised child-CLI model, ADR-0150)', () => {
  test('a sibling shell draws while one child blocks; Ctrl-C recovers the blocked shell', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(180_000);
    await bootShell(page);

    // Open a plain idle shell. All sessions share the owner store.
    const blocked = await openShellTerminal(page);

    // Install cowsay ONCE into the owner store; every terminal resolves it.
    // Lock mode (ADR-0586): the starter manifest + cowsay, replayed from a committed lock.
    const locked = await seedRegistryScenario(page, 'e2e-cowsay', {
      'package.json': 'package.json',
      'package-lock.json': 'package-lock.json',
    });
    await runTerminalLine(page, locked ? 'npm install' : 'npm install cowsay');
    // Wait for COMPLETION, not the mid-stream `+ cowsay@`: keystrokes typed
    // mid-install land in the running install's stdin (the terminal routes to
    // the foreground process). The summary line is the idle signal.
    await expectTerminalContains(page, /npm: installed \d+ package\(s\)/, 150_000);

    // A node child reading its terminal stdin BLOCKS, keeping its child alive
    // and occupying this session. No prompt returns; do NOT wait for output.
    // Confirm the line was accepted (echoed) before moving on so the child is
    // actually live when the sibling runs.
    await runTerminalLine(page, BLOCKED_LINE);
    await expectTerminalContains(page, /> node -e\b/, 10_000);
    // Its `end`/`exit` listeners are attached before any key.
    await expectTerminalContains(page, 'LISTENING', 20_000);
    // The blocked child has drawn nothing — no cow yet.
    expect(await terminalBuffer(page, blocked)).not.toContain('< hi >');

    // Open a second idle shell on the same owner.
    const sibling = await openShellTerminal(page);
    const siblingTab = page.locator(
      `.rf-terminal-tab__select[data-session-id="${sibling.sessionId}"]`,
    );
    await expect(siblingTab).toHaveAttribute('aria-selected', 'true');

    // LOAD-BEARING: the sibling child draws WHILE the first remains blocked on
    // stdin → the owner served two concurrent children and stayed responsive.
    await runTerminalLine(page, 'cowsay hi');
    await expectTerminalContains(page, '< hi >', 20_000);
    expect(await terminalBuffer(page)).toContain('^__^');
    // The first session is STILL blocked — concurrency, not serialized hand-off.
    expect(await terminalBuffer(page, blocked)).not.toContain('< hi >');

    // Switch back and Ctrl-C the blocked child. The shell resolves
    // the interrupted run as exit 130 and returns the prompt.
    const blockedTab = page.locator(
      `.rf-terminal-tab__select[data-session-id="${blocked.sessionId}"]`,
    );
    await blockedTab.click();
    await expect(blockedTab).toHaveAttribute('aria-selected', 'true');
    await page.locator('[data-testid="terminal"]').click();
    await page.keyboard.press('Control+c');

    // The session recovered: a fresh command runs and prints — proving the
    // blocked child was killed (else `echo alive` would land in cowsay's stdin).
    await runTerminalLine(page, 'echo alive');
    await expectTerminalContains(page, 'alive', 15_000);
    // Killed, as by SIGINT: exit 130, no `end` or `exit` listener ran (ADR-0619).
    expect(await terminalHistoryExitCode(page, BLOCKED_LINE)).toBe(130);
    const after = await terminalBuffer(page, blocked);
    expect(after).toContain('LISTENING');
    expect(after).not.toContain('STDIN_END');
    expect(after).not.toContain('EXIT_RAN');
  });
});
