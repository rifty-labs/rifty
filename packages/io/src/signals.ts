/** Linux x64 signals, in the order and with the aliases of Node 24.16.0 `os.constants.signals`. */
export const SIGNALS = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGIOT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGSEGV: 11,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  SIGCHLD: 17,
  SIGSTKFLT: 16,
  SIGCONT: 18,
  SIGSTOP: 19,
  SIGTSTP: 20,
  SIGTTIN: 21,
  SIGTTOU: 22,
  SIGURG: 23,
  SIGXCPU: 24,
  SIGXFSZ: 25,
  SIGVTALRM: 26,
  SIGPROF: 27,
  SIGWINCH: 28,
  SIGIO: 29,
  SIGPOLL: 29,
  SIGPWR: 30,
  SIGSYS: 31,
} as const;

export type SignalName = keyof typeof SIGNALS;

const hasOwn = Object.hasOwn;
// The first name of a number is the one Node reports (`SIGABRT`, not `SIGIOT`). Pure: a bundle that
// asks for no name, the Service Worker's, carries no table.
const NAMES = /* @__PURE__ */ (() => {
  const names: (SignalName | undefined)[] = [];
  for (const name of Object.keys(SIGNALS) as SignalName[]) names[SIGNALS[name]] ??= name;
  return names;
})();

export function isSignalName(value: unknown): value is SignalName {
  return typeof value === 'string' && hasOwn(SIGNALS, value);
}

/** The name a signal number is reported by; `undefined` for 0 and the real-time ones. */
export function signalName(number: number): SignalName | undefined {
  return NAMES[number];
}

/** Every name of a signal: `SIGABRT` is `SIGIOT` too, `SIGIO` is `SIGPOLL`. */
export function signalNames(signal: SignalName): SignalName[] {
  return (Object.keys(SIGNALS) as SignalName[]).filter((name) => SIGNALS[name] === SIGNALS[signal]);
}
