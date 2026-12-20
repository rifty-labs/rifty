import type { ParityCase } from '../../src/types.ts';

/**
 * `tty.WriteStream.prototype.getColorDepth(env)` / `hasColors(count, env)` over an explicit env
 * table (Node v24.16.0 `internal/tty.js`): every branch with set, empty and odd values, inherited
 * and accessor envs (a Proxy logs Node's read order), argument forms and bad arguments, the
 * methods' own shape. No row sets FORCE_COLOR beside NO_COLOR/NODE_DISABLE_COLORS: the warning
 * is once per process (`color-depth-warning`).
 */
const ENVS = [
  {},
  { FORCE_COLOR: '' },
  { FORCE_COLOR: '0' },
  { FORCE_COLOR: '1' },
  { FORCE_COLOR: 'true' },
  { FORCE_COLOR: '2' },
  { FORCE_COLOR: '3' },
  { FORCE_COLOR: '4' },
  { FORCE_COLOR: 'false' },
  { FORCE_COLOR: 'TRUE' },
  { FORCE_COLOR: ' 1' },
  { FORCE_COLOR: 1 },
  { FORCE_COLOR: null },
  { FORCE_COLOR: '3', TERM: 'dumb' },
  { FORCE_COLOR: '0', TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  { FORCE_COLOR: '1', NO_COLOR: '' },
  { FORCE_COLOR: '2', NODE_DISABLE_COLORS: '' },
  { NO_COLOR: '' },
  { NO_COLOR: '1' },
  { NO_COLOR: '0' },
  { NO_COLOR: 'false', TERM: 'xterm-256color' },
  { NO_COLOR: '', TERM: 'xterm-256color' },
  { NO_COLOR: 0, TERM: 'xterm-256color' },
  { NODE_DISABLE_COLORS: '1', COLORTERM: 'truecolor' },
  { NODE_DISABLE_COLORS: '', COLORTERM: 'truecolor' },
  { TERM: 'dumb' },
  { TERM: 'dumb', COLORTERM: 'truecolor' },
  { TERM: 'dumb', TMUX: '1' },
  { TERM: 'Dumb' },
  { TMUX: '1' },
  { TMUX: '' },
  { TMUX: '0', TERM: 'xterm' },
  { TF_BUILD: '1', AGENT_NAME: 'a' },
  { TF_BUILD: '', AGENT_NAME: '' },
  { TF_BUILD: 'True' },
  { AGENT_NAME: 'a', TERM: 'xterm' },
  { TF_BUILD: '1', AGENT_NAME: 'a', CI: '1', GITHUB_ACTIONS: '1' },
  { CI: '' },
  { CI: 'true' },
  { CI: 'false', TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  { CI: '1', GITHUB_ACTIONS: '' },
  { CI: '1', GITHUB_ACTIONS: 'true' },
  { CI: '1', GITLAB_CI: '1' },
  { CI: '1', APPVEYOR: '1', CIRCLECI: '1' },
  { CI: '1', TRAVIS: '1', APPVEYOR: '1' },
  { CI: '1', TRAVIS: '1' },
  { CI: '1', BUILDKITE: '1' },
  { CI: '1', DRONE: '1' },
  { CI: '1', GITEA_ACTIONS: '1' },
  { CI: '1', CIRCLECI: '1' },
  { CI: '1', CI_NAME: 'codeship' },
  { CI: '1', CI_NAME: 'Codeship' },
  { CI: '1', CI_NAME: 'codeship', TRAVIS: '1' },
  { CI: '1', JENKINS_URL: 'x' },
  { GITHUB_ACTIONS: 'true' },
  { GITHUB_ACTIONS: 'true', TERM: 'xterm' },
  { TEAMCITY_VERSION: '9.1.0' },
  { TEAMCITY_VERSION: '9.0.1' },
  { TEAMCITY_VERSION: '9.0.0' },
  { TEAMCITY_VERSION: '9.01.0' },
  { TEAMCITY_VERSION: '8.9.9' },
  { TEAMCITY_VERSION: '10.0' },
  { TEAMCITY_VERSION: '10' },
  { TEAMCITY_VERSION: '2024.1' },
  { TEAMCITY_VERSION: '' },
  { TERM_PROGRAM: 'iTerm.app' },
  { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '' },
  { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '2.9' },
  { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.4' },
  { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '10.1' },
  { TERM_PROGRAM: 'HyperTerm' },
  { TERM_PROGRAM: 'MacTerm' },
  { TERM_PROGRAM: 'Apple_Terminal', COLORTERM: 'truecolor' },
  { TERM_PROGRAM: 'vscode' },
  { TERM_PROGRAM: 'vscode', COLORTERM: 'truecolor' },
  { TERM_PROGRAM: 'iterm.app' },
  { COLORTERM: 'truecolor' },
  { COLORTERM: '24bit' },
  { COLORTERM: 'TRUECOLOR' },
  { COLORTERM: '1' },
  { COLORTERM: '' },
  { COLORTERM: 'truecolor', TERM: 'dumb' },
  ...[
    'xterm-truecolor',
    'TRUECOLOR',
    'xterm-256color',
    'xterm-256',
    'XTERM-256color',
    'xterm',
    'XTERM',
    'xterm-kitty',
    'Xterm-Kitty',
    'mosh',
    'rxvt-unicode-24bit',
    'terminator',
    'eterm',
    'cons25',
    'console',
    'cygwin',
    'dtterm',
    'gnome',
    'hurd',
    'jfbterm',
    'konsole',
    'kterm',
    'mlterm',
    'putty',
    'st',
    'ST',
    'st-256color',
    'ansi',
    'color',
    'linux',
    'direct',
    'xterm-direct',
    'con80x25',
    'con132x43',
    'conx2',
    'rxvt',
    'screen',
    'screen-256color',
    'tmux-256color',
    'tmux',
    'vt100',
    'vt220',
    'vt52',
    'foo',
    'constructor',
    '__proto__',
    'toString',
    'valueOf',
    '',
  ].map((TERM) => ({ TERM })),
  { TERM: 'xterm', COLORTERM: '1' },
  { TERM: 'foo', COLORTERM: 'x' },
  { TERM: 123 },
  { TERM: 0, COLORTERM: 'x' },
  { TERM: ['xterm-256color'] },
];

const c: ParityCase = {
  code: `
    const tty = require('node:tty');
    const proto = tty.WriteStream.prototype;
    const show = (v) => (typeof v === 'number' ? String(v) : typeof v + ':' + String(v));
    const attempt = (fn) => {
      try {
        return show(fn());
      } catch (e) {
        return 'throws ' + e.name + ' ' + (e.code ?? '-') + ' ' + e.message;
      }
    };
    for (const env of ${JSON.stringify(ENVS)}) {
      console.log(
        JSON.stringify(env),
        attempt(() => proto.getColorDepth(env)),
        [2, 16, 256, 2 ** 24].map((n) => attempt(() => proto.hasColors(n, env))).join(','),
        attempt(() => proto.hasColors(env)),
      );
    }
    const odd = {
      inheritedTerm: Object.create({ TERM: 'xterm-256color' }),
      inheritedCi: Object.create({ CI: '1', GITHUB_ACTIONS: '1' }),
      teamcityUndefined: { TEAMCITY_VERSION: undefined, TERM: 'xterm' },
      inheritedTeamcity: Object.create({ TEAMCITY_VERSION: '10.0' }),
      inheritedTfBuild: Object.assign(Object.create({ TF_BUILD: '1' }), { AGENT_NAME: 'a' }),
      nullProto: Object.assign(Object.create(null), { TERM: 'xterm-256color' }),
      accessor: { get TERM() { return 'screen'; } },
      array: [],
      fn: Object.assign(() => {}, { COLORTERM: 'truecolor' }),
      string: 'xterm',
      number: 0,
      nullEnv: null,
      boolean: true,
    };
    for (const [name, env] of Object.entries(odd)) {
      console.log(name, attempt(() => proto.getColorDepth(env)), attempt(() => proto.hasColors(16, env)));
    }
    const traced = [
      {},
      { FORCE_COLOR: '1' },
      { FORCE_COLOR: 'x' },
      { CI: '1', DRONE: '1' },
      { CI: '1' },
      { TEAMCITY_VERSION: '9.1.0' },
      { TERM_PROGRAM: 'iTerm.app' },
      { TERM: 'xterm' },
      { TERM: 'foo', COLORTERM: '1' },
      { NO_COLOR: '1' },
      { NO_COLOR: '', TERM: 'xterm' },
      { NODE_DISABLE_COLORS: '1', TERM: 'xterm' },
      { NODE_DISABLE_COLORS: 0, NO_COLOR: false },
    ];
    for (const target of traced) {
      const log = [];
      const env = new Proxy(target, {
        get(t, k, r) { log.push('get ' + String(k)); return Reflect.get(t, k, r); },
        has(t, k) { log.push('has ' + String(k)); return Reflect.has(t, k); },
        getOwnPropertyDescriptor(t, k) { log.push('own ' + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
        ownKeys(t) { log.push('keys'); return Reflect.ownKeys(t); },
      });
      const depth = attempt(() => proto.getColorDepth(env));
      console.log('trace', JSON.stringify(target), depth, log.join(','));
    }
    const forms = {
      'hasColors()': () => proto.hasColors(),
      'hasColors(undefined, undefined)': () => proto.hasColors(undefined, undefined),
      'hasColors({})': () => proto.hasColors({}),
      'hasColors(256, {TERM})': () => proto.hasColors(256, { TERM: 'xterm-256color' }),
      'hasColors(257, {TERM})': () => proto.hasColors(257, { TERM: 'xterm-256color' }),
      'hasColors(3, {})': () => proto.hasColors(3, {}),
      'hasColors(2, {})': () => proto.hasColors(2, {}),
      'hasColors(undefined, {TERM})': () => proto.hasColors(undefined, { TERM: 'xterm-256color' }),
      'hasColors(null)': () => proto.hasColors(null),
      'hasColors(16, null)': () => proto.hasColors(16, null),
      'hasColors(16, "x")': () => proto.hasColors(16, 'x'),
      'hasColors({}, {})': () => proto.hasColors({}, {}),
      'hasColors([])': () => proto.hasColors([]),
      'hasColors(1)': () => proto.hasColors(1, {}),
      'hasColors(0)': () => proto.hasColors(0, {}),
      'hasColors(-16)': () => proto.hasColors(-16, {}),
      'hasColors(2.5)': () => proto.hasColors(2.5, {}),
      'hasColors(NaN)': () => proto.hasColors(NaN, {}),
      'hasColors(Infinity)': () => proto.hasColors(Infinity, {}),
      'hasColors(2**53)': () => proto.hasColors(2 ** 53, {}),
      'hasColors(MAX_SAFE)': () => proto.hasColors(Number.MAX_SAFE_INTEGER, { TERM: 'xterm-kitty' }),
      'hasColors("16")': () => proto.hasColors('16', {}),
      'hasColors(16n)': () => proto.hasColors(16n, {}),
      'hasColors(true)': () => proto.hasColors(true, {}),
      'hasColors(Symbol)': () => proto.hasColors(Symbol('s'), {}),
      'hasColors(fn)': () => proto.hasColors(() => {}, {}),
      'hasColors(new Number(16))': () => proto.hasColors(new Number(16), {}),
      'getColorDepth(undefined) after env': () => proto.getColorDepth(undefined),
      'unbound getColorDepth': () => { const f = proto.getColorDepth; return f({ TERM: 'xterm' }); },
      'unbound hasColors': () => { const f = proto.hasColors; return f(16, { TERM: 'xterm' }); },
      'called on null': () => proto.getColorDepth.call(null, { TERM: 'xterm' }),
      'new getColorDepth': () => typeof new proto.getColorDepth({}),
    };
    // \`require('process')\`: the in-process runner's ambient \`process\` is its host's; its env is
    // put back, as each Node case's process ends with its own.
    const { env } = require('node:process');
    const saved = { ...env };
    try {
      for (const k of Object.keys(env)) delete env[k];
      env.TERM = 'xterm-256color';
      for (const [name, fn] of Object.entries(forms)) console.log(name, attempt(fn));
    } finally {
      for (const k of Object.keys(env)) delete env[k];
      Object.assign(env, saved);
    }
    for (const name of ['getColorDepth', 'hasColors']) {
      const d = Object.getOwnPropertyDescriptor(proto, name);
      const f = d.value;
      console.log(
        name,
        typeof f,
        d.writable, d.enumerable, d.configurable,
        f.name, f.length,
        Object.getOwnPropertyNames(f).sort().join(','),
        typeof f.prototype,
        Object.prototype.hasOwnProperty.call(tty.WriteStream, name),
        name in tty.ReadStream.prototype,
      );
    }
    console.log(
      'order',
      Object.keys(proto).filter((k) => ['isTTY', 'getColorDepth', 'hasColors'].includes(k)).join(','),
    );
  `,
};

export default c;
