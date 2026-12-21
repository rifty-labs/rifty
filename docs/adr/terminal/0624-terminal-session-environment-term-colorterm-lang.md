# ADR 0624: Terminal session environment: TERM, COLORTERM, LANG

Status: Proposed
Date: 2026-12

> TL;DR: a Workbench terminal session's env is the login env plus
> `TERM=xterm-256color`, `COLORTERM=truecolor`, `LANG=en_US.UTF-8`
> (`RIFTY_TERMINAL_ENV`, one constant); a run on pipes (SDK) gets none.

## Context

Sweep of 97 npm/pnpm lines vs Node 24.16.0 under a PTY: no `TERM` → pnpm's
chalk (supports-color: isatty + `TERM`) prints no colour; no UTF-8 locale var →
npm `unicode=false` (`npm ls` `+--`, `npm pack` without 📦). A real terminal
emulator sets `TERM`/`COLORTERM`; the login session sets the locale. The widget
is xterm.js 5.5: 256 colours and RGB cells (`38;2`). VS Code's xterm.js +
node-pty session sets exactly these three (`TERM` from node-pty,
`COLORTERM=truecolor`, `LANG` from its UI locale, `en_US.UTF-8` by default).

## Decision

- Values above, owned by `RIFTY_TERMINAL_ENV` beside `RIFTY_LOGIN_ENV`; mixed
  in only where a Shell is a terminal session (Workbench project runtime). The
  SDK's `sandbox.run` (pipes, like `ssh host cmd` or CI) keeps the login env.
- Session-level, as in a shell: a piped line in the terminal still sees them.
- User values win: `TERM=…` persists and survives reopen (ADR-0531 §6
  provenance: an unchanged default is not persisted, a changed one is);
  `TERM=… cmd`, `env -u TERM cmd` per command.
- `COLORTERM` included though no swept row needs it: it is what xterm.js renders.
  pnpm 11.5.2 differs between chalk level 2 and 3 only in `store find-hash` and
  its yarn formatter.
- Locale fixed, not the browser's: parity reproducible; Node's `Intl` is `en-US`
  under `en_US.UTF-8`, `C.UTF-8` and no `LANG` alike, while locale-reading CLIs
  (yargs, os-locale) get a language from `en_US` and `C` from `C.UTF-8`.

## Consequences

- 23 swept rows match Node (pnpm colour, npm Unicode glyphs).
- A browser in another language still gets `en_US.UTF-8`; rifty's `Intl` follows
  the browser (engine reading), so a non-en browser sees the two disagree.
- `console.log(200)` stays plain: TTY streams lack `getColorDepth`/`hasColors` and
  `inspect` has no `colors` (`backlog/terminal/console-auto-colour.md`).
- `export`/`unset` in a terminal line stay loud refusals
  (`backlog/shell/shell-state-environment-profile.md`).
