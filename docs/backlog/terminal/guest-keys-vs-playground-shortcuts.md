---
area: terminal
status: draft
title: Ctrl+F/R/K/S reach a program reading the terminal instead of Playground shortcuts
created: 2026-12-18
why: Playground capture-phase handlers take Ctrl+F (find), Ctrl+R (history), Ctrl+K (palette) and Ctrl+S (save) before the terminal, so a program reading the terminal never gets those keys, where Node under a Linux PTY does
sources: [PR #915 R3 review finding B]
code: [apps/playground/src/components/TerminalPanel.tsx, apps/playground/src/adapters/playground-app.tsx]
---

## Context

Found by the PR #915 R3 review (terminal stdin as a TTY). It was kept out of the
terminal-close-hangup PR. Read from source on main `0f1419411`:

- `TerminalPanel.tsx` (around line 431), keydown handler: Ctrl/Cmd+R opens
  history search when the terminal has focus and history is non-empty. Ctrl/Cmd+F
  opens find when the terminal has focus or find is open. Ctrl/Cmd+Shift+P opens
  the palette when the terminal has focus. All call `preventDefault` and
  `stopPropagation`.
- `playground-app.tsx` (around line 1386), `onKey`, a capture-phase `window`
  keydown listener: Ctrl/Cmd+K toggles the palette and Ctrl/Cmd+S (no Shift)
  saves, always. Ctrl/Cmd+W closes an editor tab when one is active.
- Neither handler checks whether a command is running in the terminal.

Oracle: Node v24.16.0 under a Linux PTY, `setRawMode(true)`, keys
`06 12 13 0b 17` (^F ^R ^S ^K ^W) written to the master → the program reads
`0612130b17` in one `data` chunk. Cooked mode: `ab^R⏎` → echo `ab^R⏎ab⏎` (REPRINT),
the program reads `61620a`; `ab^Wz⏎` erases the word (WERASE) and the program
reads `7a0a`. Probe (re-run 2026-12-18, Linux WSL2, Python 3 `pty`,
`python3 -I probe.py <node-v24.16.0>/bin/node`; that binary's `--version` prints
`v24.16.0`):

```python
import os, pty, sys, time, select
NODE = sys.argv[1]
RAW = "process.stdin.setRawMode(true);process.stdin.once('data',d=>{console.log('READ',d.toString('hex'));process.exit(0)});console.log('READY')"
COOKED = "process.stdin.on('data',d=>{console.log('READ',d.toString('hex'));process.exit(0)});console.log('READY')"
def run(src, keys):
    pid, fd = pty.fork()
    if pid == 0:
        os.execv(NODE, [NODE, '-e', src])
    out = b''
    while b'READY' not in out:
        out += os.read(fd, 1024)
    os.write(fd, keys)
    end = time.time() + 3
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.2)
        if r:
            try: out += os.read(fd, 1024)
            except OSError: break
    os.waitpid(pid, 0)
    return out
print('raw   ', run(RAW, b'\x06\x12\x13\x0b\x17'))
print('reprnt', run(COOKED, b'ab\x12\r'))
print('werase', run(COOKED, b'ab\x17z\r'))
```

Output:

```
raw    b'READY\r\nREAD 0612130b17\r\n'
reprnt b'READY\r\nab^R\r\nab\r\nREAD 61620a\r\n'
werase b'READY\r\nab\x08 \x08\x08 \x08z\r\nREAD 7a0a\r\n'
```

## Question

- Is any of these keys deliverable to a program on main, before #915 (raw mode
  and the line discipline)? If not, this item waits on #915.
- Which shortcuts may still win while a program reads the terminal (a Chromium-
  reserved key, a user-visible way out such as the palette)? That is a user
  choice, not decided here.
