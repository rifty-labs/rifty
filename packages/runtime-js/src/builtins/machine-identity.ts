import { OPENSSL_VERSION } from '../node-crypto/generated/openssl-version.ts';

// Keep login data in the process identity entry's data-only chunk. The SDK reads it
// before boot and must not initialize the guest process or its streams.
/**
 * This machine's one login account (its passwd entry). `os.userInfo()`, the
 * `process.getuid()` family and a host's login environment (`USER`, `HOME`,
 * `SHELL`) read this record, so they cannot disagree.
 */
// Node's `os.userInfo()` key order.
export const RIFTY_ACCOUNT = Object.freeze({
  uid: 1000,
  gid: 1000,
  username: 'rifty',
  homedir: '/home/rifty',
  shell: '/bin/sh',
});

/**
 * A login session's environment on this machine: what a process started
 * without an explicit `env` inherits (the Workbench terminal, an SDK run).
 */
export const RIFTY_LOGIN_ENV: Readonly<Record<string, string>> = Object.freeze({
  HOME: RIFTY_ACCOUNT.homedir,
  USER: RIFTY_ACCOUNT.username,
  SHELL: RIFTY_ACCOUNT.shell,
  PATH: '/usr/local/bin:/usr/bin:/bin',
});

/**
 * What a terminal session adds to the login env (the Workbench terminal; a run on
 * pipes has none): the widget is xterm.js, a 256-colour and 24-bit (RGB cell)
 * emulator, as VS Code's xterm.js + node-pty session declares it. Locale fixed, not
 * the browser's: parity stays reproducible (ADR-0624).
 */
export const RIFTY_TERMINAL_ENV: Readonly<Record<string, string>> = Object.freeze({
  TERM: 'xterm-256color',
  COLORTERM: 'truecolor',
  LANG: 'en_US.UTF-8',
});

const NODE_VERSION = '24.16.0';
const NODE_RELEASE_URL = `https://nodejs.org/download/release/v${NODE_VERSION}/node-v${NODE_VERSION}`;

// The Node whose behaviour rifty is proven against and whose sources it ships (ADR-0345).
const NODE_PROCESS_RELEASE_IDENTITY = Object.freeze({
  name: 'node',
  lts: 'Krypton',
  sourceUrl: `${NODE_RELEASE_URL}.tar.gz`,
  headersUrl: `${NODE_RELEASE_URL}-headers.tar.gz`,
} as const);

export const NODE_PROCESS_IDENTITY = Object.freeze({
  // The program is Node's by name and place; `platform`, `arch` and `versions.rifty` say it is rifty.
  argv0: 'node',
  execPath: '/usr/local/bin/node',
  platform: 'rifty',
  arch: 'wasm32',
  version: `v${NODE_VERSION}`,
  // Only what is true here: `v8` is that Node's V8 line without its build (the engine is the
  // host's), `zlib` and `openssl` are its own sources built to wasm; a library rifty does not carry has no key.
  // `modules` is that Node's too: programs tell Node's age by it and, without it, take it for an old one.
  versions: Object.freeze({
    node: NODE_VERSION,
    modules: '137',
    v8: '13.6.0',
    zlib: '1.3.1-e00f703',
    ...(OPENSSL_VERSION && { openssl: OPENSSL_VERSION }),
    rifty: '0.0.0',
  }),
  release: NODE_PROCESS_RELEASE_IDENTITY,
  title: 'node',
} as const);
