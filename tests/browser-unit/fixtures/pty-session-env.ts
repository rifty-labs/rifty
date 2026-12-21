/**
 * What a terminal session on an xterm.js emulator adds to the login env, as VS Code's
 * xterm.js + node-pty session sets it (TERM from node-pty, COLORTERM, LANG from its UI
 * locale): the Node oracle's for a Workbench terminal line (ADR-0624).
 */
export const PTY_SESSION_ENV = {
  TERM: 'xterm-256color',
  COLORTERM: 'truecolor',
  LANG: 'en_US.UTF-8',
} as const;
